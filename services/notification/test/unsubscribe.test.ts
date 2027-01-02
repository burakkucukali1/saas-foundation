import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { unsubscribeByLink, UnsubscribeLinkError } from '../src/application/unsubscribe.ts';
import { accessReaders } from '../src/infrastructure/access-readers.ts';
import { hmacUnsubscribeTokens } from '../src/infrastructure/unsubscribe-tokens.ts';
import { testTokens } from './support/unsubscribe.ts';

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const NOW = new Date('2026-12-19T10:00:00.000Z');
const LATER = new Date(NOW.getTime() + 60_000);
const claim = { tenantId: TENANT, subject: 'user-alice' };

describe('the token of an unsubscribe link (docs/adr/0069)', () => {
  const token = testTokens.issue(claim, LATER);

  it('gives back its claim until it expires, and fits into a link as it is', () => {
    expect(testTokens.read(token, NOW)).toEqual(claim);
    expect(testTokens.read(token, LATER)).toBeUndefined();
    expect(encodeURIComponent(token)).toBe(token);
    expect(testTokens.issue(claim, LATER)).toBe(token);
  });

  it('is refused once anything of it was changed, or another secret signed it', () => {
    const [body = '', signature = ''] = token.split('.');
    const other = Buffer.from(
      JSON.stringify({ t: TENANT, s: 'user-bob', e: LATER.getTime() / 1000 }),
    ).toString('base64url');
    const plain = createHmac('sha256', 'fictional-unsubscribe-secret-0123456789')
      .update(body)
      .digest('base64url');
    for (const forged of [
      '',
      '.',
      body,
      `${body}.`,
      `.${signature}`,
      `${other}.${signature}`,
      `${body}.${signature.slice(0, -4)}`,
      `${body}.${signature}.${signature}`,
      // The right secret for another purpose.
      `${body}.${plain}`,
      hmacUnsubscribeTokens('another-fictional-secret-0123456789abc').issue(claim, LATER),
    ]) {
      expect(testTokens.read(forged, NOW), forged).toBeUndefined();
    }
  });
});

describe('unsubscribing by link', () => {
  it('ends the subscription the token names, and no other', async () => {
    const ended: unknown[] = [];
    const unsubscribe = unsubscribeByLink({
      tokens: testTokens,
      store: {
        unsubscribe: (...args) => {
          ended.push(args);
          return Promise.resolve(true);
        },
      },
      clock: () => NOW,
    });
    await unsubscribe(testTokens.issue(claim, LATER));
    expect(ended).toEqual([[TENANT, 'user-alice']]);
    await expect(unsubscribe(testTokens.issue(claim, NOW))).rejects.toThrow(UnsubscribeLinkError);
    await expect(unsubscribe('forged.token')).rejects.toThrow(UnsubscribeLinkError);
    expect(ended).toHaveLength(1);
  });
});

describe('asking the access service who may read', () => {
  function readers(answer: (body: { subjects: string[] }) => Response) {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const ask = accessReaders({
      baseUrl: 'http://access.example.test/',
      tokens: { token: () => Promise.resolve('fictional-token') },
      fetch: (url, init) => {
        calls.push({ url: String(url instanceof Request ? url.url : url), init });
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '') as {
          subjects: string[];
        };
        return Promise.resolve(answer(body));
      },
    });
    return { ask, calls };
  }

  it('asks with its own token, a hundred subjects at a time, and joins the answers', async () => {
    const { ask, calls } = readers(({ subjects }) =>
      Response.json({ subjects: subjects.filter((each) => each !== 'user-7') }),
    );
    const subjects = Array.from({ length: 150 }, (_, index) => `user-${String(index)}`);
    const may = await ask(TENANT, subjects);
    expect(may.size).toBe(149);
    expect(may.has('user-7')).toBe(false);
    expect(calls.map(({ url }) => url)).toEqual(
      Array(2).fill(`http://access.example.test/v1/tenants/${TENANT}/permitted-subjects`),
    );
    expect(new Headers(calls[0]?.init?.headers).get('authorization')).toBe(
      'Bearer fictional-token',
    );
    expect(calls[0]?.init?.body).toContain('"permission":"notification.notifications.read"');
    const sizes = calls.map(
      ({ init }) =>
        (JSON.parse(typeof init?.body === 'string' ? init.body : '') as { subjects: string[] })
          .subjects.length,
    );
    expect(sizes).toEqual([100, 50]);
  });

  it.each([
    ['a refusal', () => new Response(null, { status: 403 })],
    ['another shape', () => Response.json({ allowed: true })],
    ['no JSON', () => new Response('<html>')],
  ])('takes %s for no answer, never for "nobody may"', async (_case, answer) => {
    await expect(readers(answer).ask(TENANT, ['user-alice'])).rejects.toThrow(
      'did not say who may read',
    );
  });

  it('takes half an answer for none', async () => {
    const { ask } = readers(({ subjects }) =>
      subjects.length === 100 ? Response.json({ subjects }) : new Response(null, { status: 503 }),
    );
    const subjects = Array.from({ length: 150 }, (_, index) => `user-${String(index)}`);
    await expect(ask(TENANT, subjects)).rejects.toThrow('did not say who may read');
  });

  it('fails when the service cannot be reached, does not answer in time, or there is no token', async () => {
    const reader = (options: Partial<Parameters<typeof accessReaders>[0]>) =>
      accessReaders({
        baseUrl: 'http://access.example.test',
        tokens: { token: () => Promise.resolve('fictional-token') },
        ...options,
      })(TENANT, ['user-alice']);
    await expect(
      reader({ fetch: () => Promise.reject(new TypeError('fetch failed')) }),
    ).rejects.toThrow('did not say who may read');
    await expect(
      reader({
        timeoutMs: 20,
        fetch: (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(init.signal?.reason as Error);
            });
          }),
      }),
    ).rejects.toThrow('did not say who may read');
    await expect(
      reader({ tokens: { token: () => Promise.reject(new Error('no token')) } }),
    ).rejects.toThrow('no token');
  });
});
