import { ServiceTokenUnavailableError, type ServiceTokens } from '@workspace/auth';
import { createLogger } from '@workspace/logger';
import { describe, expect, it, vi } from 'vitest';
import {
  DIRECTORY_CACHE_ENTRIES,
  DIRECTORY_CACHE_MS,
  DIRECTORY_LOOKUPS,
  DIRECTORY_PAUSE_MS,
  keycloakMemberDirectory,
} from '../src/infrastructure/keycloak-member-directory.ts';
import { plainText } from '../src/domain/text.ts';

// Names and addresses from Keycloak's Admin REST API (docs/adr/0052), against a fake fetch. Real
// Keycloak answers are covered by the infrastructure and end-to-end tests.

const TOKEN = 'fictional-directory-token';
const tokens: ServiceTokens = { token: () => Promise.resolve(TOKEN) };

type Answer = (subject: string) => Response | Promise<Response>;

const user = (fields: object): Response => Response.json({ id: 'ignored', ...fields });

function setUp(answer: Answer, options: { tokens?: ServiceTokens; budgetMs?: number } = {}) {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const logger = createLogger({ name: 'directory-test', level: 'silent' });
  const warn = vi.spyOn(logger, 'warn');
  let now = 0;
  const directory = keycloakMemberDirectory({
    issuer: 'https://id.example.test/realms/example',
    tokens: options.tokens ?? tokens,
    logger,
    now: () => now,
    ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
    fetch: (url, init) => {
      const href = url instanceof Request ? url.url : String(url);
      asked.push({ url: href, init });
      return Promise.resolve(answer(decodeURIComponent(href.split('/users/')[1] ?? '')));
    },
  });
  const later = (ms: number): void => {
    now += ms;
  };
  return { directory, asked, warn, later };
}

const subjects = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `user-${String(index)}`);

describe('the member directory', () => {
  it('reads each user with its own token, and keeps only a name and a verified address', async () => {
    const { directory, asked } = setUp((subject) =>
      subject === 'user-a'
        ? user({
            firstName: 'Ada',
            lastName: 'Example',
            email: 'ada@example.test',
            emailVerified: true,
            attributes: { phone: ['fictional'] },
          })
        : user({ firstName: 'Bo', email: 'someone-else@example.test', emailVerified: false }),
    );
    const profiles = await directory.profilesOf(['user-a', 'user/../b']);
    expect(profiles).toEqual(
      new Map([
        ['user-a', { name: 'Ada Example', email: 'ada@example.test' }],
        ['user/../b', { name: 'Bo' }],
      ]),
    );
    expect(asked.map((each) => each.url)).toEqual([
      'https://id.example.test/admin/realms/example/users/user-a',
      'https://id.example.test/admin/realms/example/users/user%2F..%2Fb',
    ]);
    expect(asked[0]?.init).toMatchObject({
      headers: { authorization: `Bearer ${TOKEN}` },
      redirect: 'error',
    });
  });

  it('asks again only after a minute, also for a user Keycloak does not have', async () => {
    const { directory, asked, later, warn } = setUp((subject) =>
      subject === 'gone' ? new Response(null, { status: 404 }) : user({ firstName: 'Ada' }),
    );
    await directory.profilesOf(['user-a', 'gone']);
    later(DIRECTORY_CACHE_MS - 1);
    const cached = await directory.profilesOf(['user-a', 'gone']);
    expect(cached.get('user-a')).toEqual({ name: 'Ada' });
    expect(cached.get('gone')).toEqual({});
    expect(asked).toHaveLength(2);
    later(1);
    await directory.profilesOf(['user-a']);
    expect(asked).toHaveLength(3);
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks a few at a time, at most so many for one list, and the rest for the next', async () => {
    let running = 0;
    let most = 0;
    const { directory, asked } = setUp(async (subject) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
      return user({ firstName: subject });
    });
    const all = subjects(DIRECTORY_LOOKUPS + 5);
    expect((await directory.profilesOf(all)).size).toBe(DIRECTORY_LOOKUPS);
    expect(asked).toHaveLength(DIRECTORY_LOOKUPS);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
    expect((await directory.profilesOf(all)).size).toBe(all.length);
  });

  it('forgets the oldest answers when its memory is full', async () => {
    const { directory, asked } = setUp((subject) => user({ firstName: subject }));
    const all = subjects(DIRECTORY_CACHE_ENTRIES + 1);
    for (let from = 0; from < all.length; from += DIRECTORY_LOOKUPS) {
      await directory.profilesOf(all.slice(from, from + DIRECTORY_LOOKUPS));
    }
    asked.length = 0;
    await directory.profilesOf([all.at(-1) ?? '']);
    expect(asked).toEqual([]);
    await directory.profilesOf([all[0] ?? '']);
    expect(asked).toHaveLength(1);
  });

  it('gives what it has when Keycloak fails, stops asking, and names no user in the log', async () => {
    const { directory, asked, warn, later } = setUp((subject) =>
      subject === 'user-0' ? user({ firstName: 'Ada' }) : new Response('user-1', { status: 503 }),
    );
    const profiles = await directory.profilesOf(subjects(100));
    expect(profiles).toEqual(new Map([['user-0', { name: 'Ada' }]]));
    expect(asked.length).toBeLessThan(20);
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/user-|example\.test/);
    // For a moment nobody waits for Keycloak again, but what is known is still given.
    asked.length = 0;
    later(DIRECTORY_PAUSE_MS - 1);
    expect(await directory.profilesOf(['user-0', 'user-1'])).toEqual(profiles);
    expect(asked).toEqual([]);
    later(1);
    await directory.profilesOf(['user-1']);
    expect(asked).toHaveLength(1);
  });

  it('puts nothing of an answer that is no JSON into the log', async () => {
    const { directory, warn } = setUp(() => new Response('Ada Example ada@example.test'));
    await expect(directory.profilesOf(['user-a'])).resolves.toEqual(new Map());
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).toContain('SyntaxError');
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Ada|example\.test/);
  });

  it('gives an empty profile for a user in another form', async () => {
    const { directory, warn } = setUp((subject) =>
      subject === 'user-a'
        ? user({ firstName: 7 })
        : user({ email: `${'a'.repeat(250)}@example.test`, emailVerified: true }),
    );
    await expect(directory.profilesOf(['user-a', 'user-b'])).resolves.toEqual(
      new Map([
        ['user-a', {}],
        ['user-b', {}],
      ]),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives no names without a token', async () => {
    const { directory, asked } = setUp(() => user({ firstName: 'Ada' }), {
      tokens: { token: () => Promise.reject(new ServiceTokenUnavailableError('status 401')) },
    });
    await expect(directory.profilesOf(['user-a'])).resolves.toEqual(new Map());
    expect(asked).toEqual([]);
  });

  it('waits no longer than its time for all lookups together', async () => {
    const { directory } = setUp(
      (subject) =>
        subject === 'user-0' ? user({ firstName: 'Ada' }) : new Promise<Response>(() => undefined),
      { budgetMs: 50 },
    );
    await expect(directory.profilesOf(subjects(3))).resolves.toEqual(
      new Map([['user-0', { name: 'Ada' }]]),
    );
  });
});

describe('plainText', () => {
  it('drops characters that could disguise a name, and cuts it between characters', () => {
    expect(plainText(' Ada\u202e\u200b\u0007Lin ', 200)).toBe('Ada Lin');
    expect(plainText('\u200b', 200)).toBe('');
    expect(plainText('ab😀', 3)).toBe('ab');
  });
});
