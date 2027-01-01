import { describe, expect, it } from 'vitest';
import {
  NOTICE_CONTEXT_MS,
  NOTICE_LOOKBACK_MS,
  NOTICE_OVERLAP_MS,
  securityNotices,
  type AccountContact,
} from '../src/application/security-notices.ts';
import { noticeOf, SETUP_MS, type AccountChange } from '../src/domain/security-notice.ts';
import {
  EVENTS_PAGE,
  EVENTS_PAGES,
  keycloakAccountChanges,
  keycloakAccountContacts,
} from '../src/infrastructure/keycloak-account-changes.ts';
import { startSecurityNotices } from '../src/presentation/jobs/security-notices.ts';
import { inMemorySystemEmails } from './support/in-memory-system-emails.ts';

// Emails about changes of a user's second factor (docs/adr/0053): which change is worth one, that
// each goes out once whatever fails in between, and what is read from Keycloak.

const START = new Date('2026-12-30T10:00:00.000Z');
const after = (ms: number): Date => new Date(START.getTime() + ms);
const uuid = (n: number): string => `0a0a0a0a-0000-4000-8000-${String(n).padStart(12, '0')}`;

function change(n: number, values: Partial<AccountChange> = {}): AccountChange {
  return {
    id: uuid(n),
    subject: 'user-a',
    at: START,
    change: 'set',
    factor: 'authenticator',
    ...values,
  };
}

describe('the notice for a change', () => {
  it('is for the app set up or removed, and for new codes, not for codes removed', () => {
    const kind = (values: Partial<AccountChange>) => {
      const one = change(1, values);
      return noticeOf(one, [one]);
    };
    expect(kind({})).toBe('two-factor-enabled');
    expect(kind({ change: 'removed' })).toBe('two-factor-disabled');
    expect(kind({ factor: 'recovery-codes', session: 'f' })).toBe('recovery-codes-regenerated');
    expect(kind({ factor: 'recovery-codes', change: 'removed' })).toBeUndefined();
  });

  it('leaves out the first codes, which come with the app, but only of that session and user', () => {
    const codes = change(2, { factor: 'recovery-codes', session: 's-1' });
    const withApp = (values: Partial<AccountChange>) =>
      noticeOf(codes, [change(1, { session: 's-1', ...values }), codes]);
    expect(withApp({})).toBeUndefined();
    expect(withApp({ session: 's-2' })).toBe('recovery-codes-regenerated');
    expect(withApp({ subject: 'user-b' })).toBe('recovery-codes-regenerated');
    expect(withApp({ change: 'removed' })).toBe('recovery-codes-regenerated');
    // Codes made later than a setup takes may be someone else's.
    expect(withApp({ at: after(-SETUP_MS) })).toBeUndefined();
    expect(withApp({ at: after(-SETUP_MS - 1) })).toBe('recovery-codes-regenerated');
    // Without a session to compare, a notice too many beats one too few.
    const unknown = change(2, { factor: 'recovery-codes' });
    expect(noticeOf(unknown, [change(1), unknown])).toBe('recovery-codes-regenerated');
  });

  it('tells about new codes also right after the setup, in the same session', () => {
    const app = change(1, { session: 's-1' });
    const first = change(2, { factor: 'recovery-codes', session: 's-1' });
    const other = change(3, { subject: 'user-b' });
    const second = change(4, { factor: 'recovery-codes', session: 's-1' });
    const all = [app, first, other, second];
    expect(all.map((each) => noticeOf(each, all))).toEqual([
      'two-factor-enabled',
      undefined,
      'two-factor-enabled',
      'recovery-codes-regenerated',
    ]);
  });
});

function setup(changes: AccountChange[] = []) {
  const memory = inMemorySystemEmails();
  const asked: string[] = [];
  const from: Date[] = [];
  const state: {
    now: Date;
    next?: Date;
    broken: Set<string>;
    contact: AccountContact | undefined;
  } = {
    now: START,
    broken: new Set(),
    contact: { address: 'user@example.test', locale: 'de' },
  };
  const make = () =>
    securityNotices({
      changes: {
        since: (since) => {
          from.push(since);
          return Promise.resolve({
            // As Keycloak: nothing from before, oldest first.
            changes: changes.filter(({ at }) => at >= since),
            ...(state.next === undefined ? {} : { next: state.next }),
          });
        },
      },
      contacts: {
        contactOf: (subject) => {
          asked.push(subject);
          return state.broken.has(subject)
            ? Promise.reject(new Error('fictional outage'))
            : Promise.resolve(state.contact);
        },
      },
      log: memory.notices,
      clock: () => state.now,
    });
  return { memory, asked, from, state, changes, make };
}

describe('the security notices', () => {
  it('are queued once per change, in the language of the account, also after a restart', async () => {
    const { memory, asked, make } = setup([change(1)]);
    const notices = make();
    expect(await notices.round()).toEqual({ queued: 1, errors: 0 });
    expect(await notices.round()).toEqual({ queued: 0, errors: 0 });
    expect(await make().round()).toEqual({ queued: 0, errors: 0 });
    // Someone whose notice exists is not looked up again.
    expect(asked).toEqual(['user-a']);
    expect(memory.rows).toMatchObject([
      {
        id: uuid(1),
        kind: 'two-factor-enabled',
        locale: 'de',
        tenantId: undefined,
        queued: { to: 'user@example.test' },
      },
    ]);
  });

  it('start with all Keycloak still has, and then read a while back each time', async () => {
    const { from, state, make } = setup();
    const notices = make();
    await notices.round();
    state.now = after(5000);
    await notices.round();
    expect(from).toEqual([after(-NOTICE_LOOKBACK_MS), after(-NOTICE_OVERLAP_MS)]);
  });

  it('go on where the source stopped when there was more than one round reads', async () => {
    const { from, state, make } = setup([change(1)]);
    const notices = make();
    state.next = after(-1000);
    await notices.round();
    delete state.next;
    await notices.round();
    await notices.round();
    expect(from.slice(1)).toEqual([after(-1000), after(-NOTICE_OVERLAP_MS)]);
  });

  it('do not wait for a user whose lookup fails, and try that one again', async () => {
    const { memory, from, state, make } = setup([change(1), change(2, { subject: 'user-b' })]);
    state.broken.add('user-a');
    const notices = make();
    expect(await notices.round()).toEqual({ queued: 1, errors: 1 });
    // Long after the change left the window that is read, and reading went on.
    state.now = after(3 * NOTICE_OVERLAP_MS);
    expect(await notices.round()).toEqual({ queued: 0, errors: 1 });
    expect(from[1]).toEqual(after(-NOTICE_OVERLAP_MS));
    state.broken.clear();
    expect(await notices.round()).toEqual({ queued: 1, errors: 0 });
    expect(memory.rows.map(({ id }) => id)).toEqual([uuid(2), uuid(1)]);
  });

  it('never take the codes of a setup for new ones, whenever the setup leaves the window', async () => {
    const codesAt = 20_000;
    const { memory, state, make } = setup([
      change(1, { session: 's-1' }),
      change(2, { factor: 'recovery-codes', session: 's-1', at: after(codesAt) }),
    ]);
    const notices = make();
    for (let minutes = 1; minutes <= 180; minutes += 1) {
      // Ten seconds after the full minute: some rounds start between the two changes.
      state.now = after(minutes * 60_000 + codesAt / 2);
      await notices.round();
    }
    expect(memory.rows.map(({ kind }) => kind)).toEqual(['two-factor-enabled']);
    // The same after a restart, when Keycloak still has the second one only.
    state.now = after(NOTICE_LOOKBACK_MS + codesAt / 2);
    await make().round();
    state.now = after(NOTICE_LOOKBACK_MS - NOTICE_CONTEXT_MS + codesAt / 2);
    await make().round();
    expect(memory.rows).toHaveLength(1);
  });

  it('keep what they read when the table does not answer', async () => {
    const { memory, state, make } = setup([change(1)]);
    const working = memory.notices.unknown;
    const notices = make();
    memory.notices.unknown = () => Promise.reject(new Error('fictional outage'));
    await expect(notices.round()).rejects.toThrow('fictional outage');
    memory.notices.unknown = working;
    state.now = after(3 * NOTICE_OVERLAP_MS);
    expect(await notices.round()).toEqual({ queued: 1, errors: 0 });
  });

  it('go to nobody without a verified address, and do not ask for them every round', async () => {
    const { memory, asked, state, make } = setup([change(1)]);
    state.contact = undefined;
    const notices = make();
    expect(await notices.round()).toEqual({ queued: 0, errors: 0 });
    await notices.round();
    expect(asked).toHaveLength(1);
    expect(memory.rows).toEqual([]);
  });
});

const ISSUER = 'https://id.example.test/realms/example';
const tokens = { token: () => Promise.resolve('fictional-service-token') };

/** Keycloak's answers in turn; the last one repeats. */
function keycloak(...answers: { status?: number; body?: unknown }[]) {
  const urls: URL[] = [];
  const authorizations: (string | null)[] = [];
  const send: typeof fetch = (input, init) => {
    urls.push(new URL(input instanceof Request ? input.url : String(input)));
    authorizations.push(new Headers(init?.headers).get('authorization'));
    const answer = answers[Math.min(urls.length, answers.length) - 1];
    return Promise.resolve(
      new Response(JSON.stringify(answer?.body ?? null), { status: answer?.status ?? 200 }),
    );
  };
  return { urls, authorizations, options: { issuer: ISSUER, tokens, fetch: send } };
}

const event = (n: number, values: Record<string, unknown> = {}) => ({
  id: uuid(n),
  time: START.getTime() + n,
  type: 'UPDATE_CREDENTIAL',
  userId: 'user-a',
  ipAddress: '192.0.2.1',
  details: { credential_type: 'otp', code_id: 'visit-1' },
  ...values,
});

describe('the account changes Keycloak recorded', () => {
  it('are asked for by type and time, as the service itself, and hold no IP address', async () => {
    const { urls, authorizations, options } = keycloak({
      body: [
        event(1),
        event(2, { type: 'REMOVE_CREDENTIAL', details: { credential_type: 'otp' } }),
        event(3, { details: { credential_type: 'recovery-authn-codes', code_id: 'visit-1' } }),
        event(4, { details: { credential_type: 'password' } }),
        { id: 'of another form' },
      ],
    });
    const common = { subject: 'user-a' };
    expect(await keycloakAccountChanges(options).since(START)).toEqual({
      changes: [
        {
          ...common,
          id: uuid(1),
          at: after(1),
          change: 'set',
          factor: 'authenticator',
          session: 'visit-1',
        },
        { ...common, id: uuid(2), at: after(2), change: 'removed', factor: 'authenticator' },
        {
          ...common,
          id: uuid(3),
          at: after(3),
          change: 'set',
          factor: 'recovery-codes',
          session: 'visit-1',
        },
      ],
    });
    expect(urls[0]?.pathname).toBe('/admin/realms/example/events');
    expect(urls[0]?.searchParams.getAll('type')).toEqual([
      'UPDATE_CREDENTIAL',
      'REMOVE_CREDENTIAL',
    ]);
    expect(urls[0]?.searchParams.get('dateFrom')).toBe(String(START.getTime()));
    expect(urls[0]?.searchParams.get('direction')).toBe('asc');
    expect(authorizations).toEqual(['Bearer fictional-service-token']);
  });

  it('are read page by page, up to a limit, with the time to go on from', async () => {
    const page = Array.from({ length: EVENTS_PAGE }, (_, index) =>
      event(index, { details: { credential_type: 'password' } }),
    );
    const two = keycloak({ body: page }, { body: [event(500)] });
    expect((await keycloakAccountChanges(two.options).since(START)).changes).toHaveLength(1);
    expect(two.urls.map((url) => url.searchParams.get('first'))).toEqual([
      '0',
      String(EVENTS_PAGE),
    ]);

    // Also when none of them is a change this service tells about.
    const endless = keycloak({ body: page });
    expect(await keycloakAccountChanges(endless.options).since(START)).toEqual({
      changes: [],
      next: after(EVENTS_PAGE - 1),
    });
    expect(endless.urls).toHaveLength(EVENTS_PAGES);
  });

  it('fail when Keycloak refuses, naming the status only', async () => {
    const { options } = keycloak({ status: 403, body: { error: 'secret detail' } });
    await expect(keycloakAccountChanges(options).since(START)).rejects.toMatchObject({
      name: 'KeycloakReadError (403)',
      message: 'Keycloak answered with status 403',
    });
  });
});

describe('where a user gets the notice', () => {
  const contact = (status: number, body?: unknown) => {
    const { urls, options } = keycloak({ status, body });
    return { urls, answer: keycloakAccountContacts(options).contactOf('user/../a') };
  };

  it('is the verified address, in the language of the account or English', async () => {
    const user = { email: 'a@example.test', emailVerified: true };
    const german = contact(200, { ...user, attributes: { locale: ['de'] } });
    expect(await german.answer).toEqual({ address: 'a@example.test', locale: 'de' });
    const turkish = contact(200, { ...user, attributes: { locale: ['tr'] } });
    expect(await turkish.answer).toEqual({ address: 'a@example.test', locale: 'tr' });
    expect(german.urls[0]?.pathname).toBe('/admin/realms/example/users/user%2F..%2Fa');
    for (const attributes of [undefined, {}, { locale: ['fr'] }]) {
      expect(await contact(200, { ...user, attributes }).answer).toMatchObject({ locale: 'en' });
    }
  });

  it('is nowhere for an unverified address or a user who is gone, and an outage is a failure', async () => {
    expect(await contact(200, { email: 'a@example.test' }).answer).toBeUndefined();
    expect(await contact(200, { emailVerified: true }).answer).toBeUndefined();
    expect(await contact(404).answer).toBeUndefined();
    // Addresses the table of emails would refuse, every round again.
    for (const email of ['"a b"@example.test', `${'a'.repeat(250)}@example.test`, 'none']) {
      expect(await contact(200, { email, emailVerified: true }).answer).toBeUndefined();
    }
    await expect(contact(500).answer).rejects.toThrow('500');
  });
});

describe('the rounds of the security notices', () => {
  it('say each kind of failure once, and its end, without the message', async () => {
    const lines: unknown[][] = [];
    const reports = [
      () => Promise.reject(new TypeError('secret address')),
      () => Promise.reject(new TypeError('secret address')),
      () => Promise.resolve({ queued: 0, errors: 1 }),
      () => Promise.resolve({ queued: 1, errors: 0 }),
    ];
    const rounds = startSecurityNotices({
      notices: {
        round: () => (reports.shift() ?? (() => Promise.resolve({ queued: 0, errors: 0 })))(),
      },
      intervalMs: 1,
      logger: {
        info: (...args: unknown[]) => lines.push(['info', ...args]),
        error: (...args: unknown[]) => lines.push(['error', ...args]),
      },
    });
    const deadline = Date.now() + 2000;
    while (lines.length < 4 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await rounds.stop();
    expect(lines).toEqual([
      ['error', { error: 'TypeError' }, 'security notices could not be queued; trying again'],
      ['error', { error: 'some changes' }, 'security notices could not be queued; trying again'],
      ['info', { queued: 1, errors: 0 }, 'security notices queued'],
      ['info', {}, 'security notices are queued again'],
    ]);
  });
});
