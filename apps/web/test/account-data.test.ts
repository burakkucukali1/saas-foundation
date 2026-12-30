import { ApiError } from '@workspace/web-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The backend-for-frontend's calls to Keycloak's Account API and, for the password email, to the
// notification service (docs/adr/0050), with the token and the HTTP answers given here.

const warned = vi.hoisted((): unknown[] => []);
const session = vi.hoisted(() => ({ token: 'fictional-token' }));
vi.mock('server-only', () => ({}));
vi.mock('../src/server/access-token.ts', () => ({
  NotSignedInError: class NotSignedInError extends Error {},
  currentAccessToken: () => Promise.resolve(session.token),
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

const {
  disableTwoFactor,
  headerProfile,
  myProfile,
  requestPasswordReset,
  twoFactorStatus,
  updateProfile,
} = await import('../src/server/account-data.ts');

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
  session.token = 'fictional-token';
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
    expect(await headerProfile(5)).toBeUndefined();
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

describe('two-factor authentication', () => {
  const CREDENTIALS = 'http://identity.example.test/realms/fictional/account/credentials';
  const credential = (type: string, id: string, credentialData = '{}'): unknown => ({
    type,
    category: 'two-factor',
    userCredentialMetadatas: [{ credential: { id, type, credentialData } }],
  });
  const password = credential('password', 'password-id');
  const app = credential('otp', 'app-id', '{"digits":6}');
  const codes = credential(
    'recovery-authn-codes',
    'codes-id',
    '{"algorithm":"SHA-512","totalCodes":12,"remainingCodes":7}',
  );
  /** An access token of a sign-in this many seconds ago; its signature is not looked at. */
  const signedIn = (secondsAgo: number): void => {
    const claims = { auth_time: Math.floor(Date.now() / 1000) - secondsAgo };
    session.token = `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fictional`;
  };
  const holds = (...credentials: unknown[]): void => {
    answer((method) => (method === 'GET' ? { status: 200, body: credentials } : { status: 204 }));
  };
  const asked = (): string[] => sent.map(({ method, url }) => `${method} ${url}`);

  it('is off with a password only, and on with an app or codes', async () => {
    signedIn(10);
    holds(password, { type: 'otp' });
    expect(await twoFactorStatus()).toEqual({
      enabled: false,
      recoveryCodes: undefined,
      signedInRecently: true,
    });
    holds(password, app, codes);
    expect(await twoFactorStatus()).toMatchObject({
      enabled: true,
      recoveryCodes: { remaining: 7, total: 12 },
    });
    // Keycloak still asks for a code then.
    holds(password, codes);
    expect(await twoFactorStatus()).toMatchObject({ enabled: true });
  });

  it('fails for recovery codes it cannot count, rather than showing a wrong number', async () => {
    for (const data of ['not JSON', '{"totalCodes":12}']) {
      holds(credential('recovery-authn-codes', 'codes-id', data));
      await expect(twoFactorStatus()).rejects.toMatchObject({ status: 502 });
    }
  });

  it('is turned off after a recent sign-in: the codes first, then the app, never the password', async () => {
    signedIn(4 * 60);
    holds(password, app, codes);
    await disableTwoFactor();
    expect(asked()).toEqual([
      `GET ${CREDENTIALS}`,
      `DELETE ${CREDENTIALS}/codes-id`,
      `DELETE ${CREDENTIALS}/app-id`,
    ]);
    expect(sent.every(({ authorization }) => authorization === `Bearer ${session.token}`)).toBe(
      true,
    );
  });

  it.each([
    [
      'an older sign-in',
      () => {
        signedIn(6 * 60);
      },
    ],
    [
      'a token without the time',
      () => {
        session.token = 'e30.e30.fictional';
      },
    ],
    [
      'a token that is none',
      () => {
        session.token = 'fictional-token';
      },
    ],
  ])('is not turned off after %s: nothing is sent', async (_, given) => {
    given();
    holds(app, codes);
    await expect(disableTwoFactor()).rejects.toMatchObject({
      status: 403,
      problem: { code: 'sign-in-again' },
    });
    expect(sent).toEqual([]);
  });

  it('goes on when a factor is gone already, and keeps the app when the codes stay', async () => {
    signedIn(10);
    const failing = (status: number): void => {
      answer((method, url) => {
        if (method === 'GET') return { status: 200, body: [app, codes] };
        return { status: url.endsWith('/codes-id') ? status : 204 };
      });
    };
    failing(404);
    await disableTwoFactor();
    expect(asked().at(-1)).toBe(`DELETE ${CREDENTIALS}/app-id`);
    failing(500);
    await expect(disableTwoFactor()).rejects.toMatchObject({ status: 500 });
    expect(asked().at(-1)).toBe(`DELETE ${CREDENTIALS}/codes-id`);
  });
});
