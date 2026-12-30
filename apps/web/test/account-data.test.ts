import { ApiError } from '@workspace/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The backend-for-frontend's calls to Keycloak's Account API and, for the password email, to the
// notification service (docs/adr/0050), with the token and the HTTP answers given here.

const warned = vi.hoisted((): unknown[] => []);
vi.mock('server-only', () => ({}));
vi.mock('../src/server/access-token.ts', () => ({
  NotSignedInError: class NotSignedInError extends Error {},
  currentAccessToken: () => Promise.resolve('fictional-token'),
}));
vi.mock('../src/server/runtime.ts', () => ({
  webRuntime: () =>
    Promise.resolve({
      config: {
        issuer: new URL('http://identity.example.test/realms/fictional'),
        notificationUrl: new URL('http://notification.example.test'),
      },
      logger: { warn: (...entry: unknown[]) => warned.push(entry) },
    }),
}));

const { headerProfile, myProfile, requestPasswordReset, updateProfile } =
  await import('../src/server/account-data.ts');

const ACCOUNT = 'http://identity.example.test/realms/fictional/account/?userProfileMetadata=false';
const RESET = 'http://notification.example.test/me/password-reset-emails';
const account = {
  id: 'fictional-id',
  username: 'alice',
  firstName: 'Alice',
  lastName: 'Example',
  email: 'alice@example.test',
  emailVerified: true,
  attributes: { locale: ['en'], phone: ['+00 000'] },
};

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
  readonly authorization: string | null;
}
const sent: Sent[] = [];

function answer(route: (method: string, url: string) => { status: number; body?: unknown }): void {
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    sent.push({
      method,
      url,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      authorization: new Headers(init?.headers).get('authorization'),
    });
    const { status, body } = route(method, url);
    return Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });
}

/** Keycloak and the notification service both do what is asked. */
const works = (method: string): { status: number; body?: unknown } =>
  method === 'GET' ? { status: 200, body: account } : { status: 204 };

beforeEach(() => {
  sent.length = 0;
  warned.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the profile', () => {
  it("is read from Keycloak with the user's own token, as one name", async () => {
    answer(works);
    expect(await myProfile()).toEqual({
      username: 'alice',
      name: 'Alice Example',
      email: 'alice@example.test',
      emailVerified: true,
    });
    expect(sent).toEqual([
      { method: 'GET', url: ACCOUNT, body: undefined, authorization: 'Bearer fictional-token' },
    ]);
  });

  it('of an account without names or an address is empty, not a failure', async () => {
    answer(() => ({ status: 200, body: { username: 'carol' } }));
    expect(await myProfile()).toEqual({ username: 'carol', name: '', emailVerified: false });
  });

  it('is left out of the header when Keycloak fails, which is logged, or takes too long', async () => {
    answer(works);
    expect(await headerProfile()).toMatchObject({ name: 'Alice Example' });
    answer(() => ({ status: 500 }));
    expect(await headerProfile()).toBeUndefined();
    expect(warned).toEqual([[{ error: 'ApiError', status: 500 }, 'header profile failed']]);
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const start = Date.now();
    expect(await headerProfile()).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(4_000);
  });

  it('is changed in its names only: what else Keycloak holds is sent back as it was', async () => {
    answer(works);
    expect(await updateProfile({ name: 'Alice Maria Muster' })).toMatchObject({
      name: 'Alice Maria Muster',
    });
    expect(sent.map(({ method }) => method)).toEqual(['GET', 'POST']);
    expect(sent[1]).toMatchObject({
      url: ACCOUNT,
      body: { ...account, firstName: 'Alice Maria', lastName: 'Muster' },
      authorization: 'Bearer fictional-token',
    });
  });

  it('that Keycloak does not accept is "not accepted"; any other failure stays one', async () => {
    answer((method) => (method === 'GET' ? works(method) : { status: 400, body: {} }));
    await expect(updateProfile({ name: 'Alice' })).rejects.toMatchObject({ status: 422 });
    answer((method) => (method === 'GET' ? works(method) : { status: 500 }));
    await expect(updateProfile({ name: 'Alice' })).rejects.toMatchObject({ status: 500 });
  });
});

describe('the password email', () => {
  it('is asked for once the account holds its language, with nothing else changed', async () => {
    answer(works);
    await requestPasswordReset({ locale: 'de' });
    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${ACCOUNT}`,
      `POST ${ACCOUNT}`,
      `POST ${RESET}`,
    ]);
    expect(sent[1]?.body).toEqual({
      ...account,
      attributes: { ...account.attributes, locale: ['de'] },
    });
    // Neither an address nor a user: the service takes both from the token.
    expect(sent[2]).toMatchObject({
      body: { locale: 'de' },
      authorization: 'Bearer fictional-token',
    });
  });

  it('changes nothing in the account that has the language already', async () => {
    answer(works);
    await requestPasswordReset({ locale: 'en' });
    expect(sent.map(({ method }) => method)).toEqual(['GET', 'POST']);
    expect(sent[1]?.url).toBe(RESET);
  });

  it('goes out even when the language could not be saved, which is logged without details', async () => {
    answer((_, url) => (url === RESET ? { status: 204 } : { status: 500, body: account }));
    await requestPasswordReset({ locale: 'de' });
    expect(sent.at(-1)?.url).toBe(RESET);
    expect(warned).toEqual([
      [{ error: 'ApiError', status: 500 }, 'saving the email language failed'],
    ]);
  });

  it("passes the service's refusal on, with its code", async () => {
    answer((method, url) =>
      url === RESET ? { status: 429, body: { status: 429, code: 'daily-limit' } } : works(method),
    );
    const failure = await requestPasswordReset({ locale: 'en' }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 429, problem: { code: 'daily-limit' } });
  });
});
