import { createHash } from 'node:crypto';
import { createLogger } from '@workspace/logger';
import {
  CookieJar,
  startTestKeycloak,
  startTestRedis,
  type TestKeycloak,
  type TestRedis,
} from '@workspace/testing';
import * as oidc from 'openid-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createAuthService,
  discoverIdentityProvider,
  LoginError,
  SessionBusyError,
  type AuthService,
} from '../src/server/auth-service.ts';
import { createRedisClient, type RedisClient } from '../src/server/redis.ts';
import { deriveSessionKey } from '../src/server/session-crypto.ts';
import {
  createSessionStore,
  type SessionData,
  type SessionStore,
} from '../src/server/session-store.ts';

// The backend-for-frontend against a real Keycloak (realm of infra/) and a real Redis (users and
// ACL of infra/compose.yaml): login, encrypted storage, refresh without races, logout, revocation.

const WEB_PORT = 3000;
const baseUrl = new URL(`http://localhost:${String(WEB_PORT)}`);

let keycloak: TestKeycloak;
let redis: TestRedis;
let webClient: RedisClient;
let adminClient: RedisClient;
let identityProvider: oidc.Configuration;
let store: SessionStore;
let auth: AuthService;
let clock = 0;
let tokenRequests: string[] = [];
/** Runs before each request to the token endpoint, for tests that interfere with a refresh. */
let beforeTokenRequest: (() => Promise<void>) | undefined;

const now = (): number => Date.now() + clock;
const hash = (value: string): string => createHash('sha256').update(value).digest('base64url');
const sessionKey = (sessionId: string): string =>
  `${redis.keyPrefix('web')}session:${hash(sessionId)}`;
const lockKey = (sessionId: string): string => `${redis.keyPrefix('web')}lock:${hash(sessionId)}`;
const userKey = (subject: string): string => `${redis.keyPrefix('web')}user:${hash(subject)}`;

/** Session data without Keycloak, for tests of the store alone (fictional tokens). */
function fictionalSession(subject: string, lifetimeMs: number): SessionData {
  return {
    subject,
    username: 'fictional',
    idToken: 'fictional-id-token',
    accessToken: 'fictional-access-token',
    accessTokenExpiresAt: now() + 60_000,
    refreshToken: 'fictional-refresh-token',
    refreshTokenExpiresAt: now() + lifetimeMs,
    createdAt: now(),
  };
}

async function signIn(username: 'alice' | 'bob', returnTo = '/account'): Promise<string> {
  const { authorizationUrl, loginId } = await auth.startLogin(returnTo);
  const callback = await keycloak.authorize(
    authorizationUrl.href,
    { username, password: keycloak.secrets.testUserPassword },
    auth.redirectUri,
  );
  const { sessionId } = await auth.finishLogin(callback, loginId, undefined);
  return sessionId;
}

/** Uses a refresh token directly at Keycloak, as an attacker holding a stolen copy would. */
async function refreshDirectly(refreshToken: string): Promise<number> {
  const response = await fetch(`${keycloak.issuer()}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: 'web',
      client_secret: keycloak.secrets.webClientSecret,
    }),
  });
  await response.body?.cancel();
  return response.status;
}

beforeAll(async () => {
  [keycloak, redis] = await Promise.all([
    startTestKeycloak({ webPort: WEB_PORT }),
    startTestRedis(),
  ]);
  webClient = createRedisClient(redis.url('web'));
  adminClient = createRedisClient(redis.url('admin'));
  await Promise.all([webClient.connect(), adminClient.connect()]);
  identityProvider = await discoverIdentityProvider({
    issuer: new URL(keycloak.issuer()),
    clientId: 'web',
    clientSecret: keycloak.secrets.webClientSecret,
  });
  // Counts the calls to the token endpoint (code exchange and refresh).
  identityProvider[oidc.customFetch] = async (url, options) => {
    if (url.endsWith('/token')) {
      tokenRequests.push(url);
      await beforeTokenRequest?.();
    }
    // openid-client's option type is wider than RequestInit's (Uint8Array bodies); it passes them on as is.
    return fetch(url, options as RequestInit);
  };
  store = createSessionStore({
    redis: webClient,
    keyPrefix: redis.keyPrefix('web'),
    key: deriveSessionKey('fictional-session-secret-0123456789abcdef', 'example-product'),
    now,
  });
  auth = createAuthService({
    identityProvider,
    store,
    baseUrl,
    logger: createLogger({ name: 'web-test', level: 'silent' }),
    now,
  });
});

afterAll(async () => {
  await Promise.all([webClient.close(), adminClient.close()]);
  await Promise.all([keycloak.stop(), redis.stop()]);
});

beforeEach(async () => {
  clock = 0;
  tokenRequests = [];
  beforeTokenRequest = undefined;
  await adminClient.flushDb();
});

describe('login', () => {
  it('creates a session for the user and returns to the requested page, as resolved', async () => {
    const { authorizationUrl, loginId } = await auth.startLogin('/a/../account?tab=1');
    expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorizationUrl.searchParams.get('redirect_uri')).toBe(
      `http://localhost:${String(WEB_PORT)}/auth/callback`,
    );
    const callback = await keycloak.authorize(
      authorizationUrl.href,
      { username: 'alice', password: keycloak.secrets.testUserPassword },
      auth.redirectUri,
    );
    const { sessionId, returnTo } = await auth.finishLogin(callback, loginId, undefined);
    expect(returnTo).toBe('/account?tab=1');
    const session = await auth.currentSession(sessionId);
    expect(session?.username).toBe('alice');
  });

  it.each([
    '//evil.example.test/',
    'https://evil.example.test/',
    '/\\evil.example.test',
    '/.//evil.example.test',
    '/\t/evil.example.test',
    '/\r\nSet-Cookie: a=b',
  ])('returns to the home page instead of %j', async (returnTo) => {
    const { authorizationUrl, loginId } = await auth.startLogin(returnTo);
    const callback = await keycloak.authorize(
      authorizationUrl.href,
      { username: 'alice', password: keycloak.secrets.testUserPassword },
      auth.redirectUri,
    );
    expect((await auth.finishLogin(callback, loginId, undefined)).returnTo).toBe('/');
  });

  it('stores the session encrypted, under a hash of its id, expiring with the refresh token', async () => {
    const sessionId = await signIn('alice');
    const session = await store.readSession(sessionId);
    const raw = await adminClient.get(sessionKey(sessionId));
    expect(raw).toMatch(/^v1\./);
    for (const secret of [session?.accessToken, session?.refreshToken, session?.idToken, 'alice']) {
      expect(raw).not.toContain(secret);
    }
    const keys = await adminClient.keys('*');
    expect(keys.some((key) => key.includes(sessionId))).toBe(false);
    const ttl = await adminClient.pTTL(sessionKey(sessionId));
    expect(ttl).toBeGreaterThan(25 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(30 * 60 * 1000);
    // The user's session index lives at least as long as the session (read a moment later).
    expect(await adminClient.pTTL(userKey(session?.subject ?? ''))).toBeGreaterThan(ttl - 1_000);
  });

  it('reads nothing from data sealed with another key, or from damaged data', async () => {
    const sessionId = await store.createSession(fictionalSession('user-a', 60_000));
    const otherKey = createSessionStore({
      redis: webClient,
      keyPrefix: redis.keyPrefix('web'),
      key: deriveSessionKey('another-fictional-secret-0123456789abcdef', 'example-product'),
    });
    expect(await otherKey.readSession(sessionId)).toBeUndefined();
    await adminClient.set(sessionKey(sessionId), 'garbage');
    expect(await store.readSession(sessionId)).toBeUndefined();
  });

  it("keeps only live sessions in the user's index", async () => {
    await store.createSession(fictionalSession('user-b', 1_000));
    clock = 2_000; // the first session has expired
    await store.createSession(fictionalSession('user-b', 60_000));
    expect(await adminClient.zCard(userKey('user-b'))).toBe(1);
  });

  it('applies the Redis key boundary inside scripts too', async () => {
    await expect(
      webClient.eval("return redis.call('GET', KEYS[1])", { keys: ['other:probe'] }),
    ).rejects.toThrow(/No permissions to access a key/);
    await expect(webClient.eval("return redis.call('GET', 'other:probe')")).rejects.toThrow(
      /No permissions to access a key/,
    );
  });

  it('refuses the password grant for the web client: passwords go only to the login page', async () => {
    const response = await fetch(`${keycloak.issuer()}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'password',
        client_id: 'web',
        client_secret: keycloak.secrets.webClientSecret,
        username: 'alice',
        password: keycloak.secrets.testUserPassword,
      }),
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe('unauthorized_client');
  });

  it('finishes a login only once', async () => {
    const { authorizationUrl, loginId } = await auth.startLogin('/');
    const callback = await keycloak.authorize(
      authorizationUrl.href,
      { username: 'alice', password: keycloak.secrets.testUserPassword },
      auth.redirectUri,
    );
    await auth.finishLogin(callback, loginId, undefined);
    await expect(auth.finishLogin(callback, loginId, undefined)).rejects.toThrow(
      new LoginError('no-pending-login'),
    );
  });

  it('refuses a redirect without the login cookie, or for another login (state)', async () => {
    const first = await auth.startLogin('/');
    const second = await auth.startLogin('/');
    const callback = await keycloak.authorize(
      first.authorizationUrl.href,
      { username: 'alice', password: keycloak.secrets.testUserPassword },
      auth.redirectUri,
    );
    await expect(auth.finishLogin(callback, undefined, undefined)).rejects.toMatchObject({
      reason: 'no-pending-login',
    });
    await expect(auth.finishLogin(callback, second.loginId, undefined)).rejects.toMatchObject({
      reason: 'rejected',
    });
  });

  it("ends the browser's previous session when it signs in again", async () => {
    const previous = await signIn('alice');
    const { authorizationUrl, loginId } = await auth.startLogin('/');
    const callback = await keycloak.authorize(
      authorizationUrl.href,
      { username: 'bob', password: keycloak.secrets.testUserPassword },
      auth.redirectUri,
    );
    const { sessionId } = await auth.finishLogin(callback, loginId, previous);
    expect(sessionId).not.toBe(previous);
    expect(await store.readSession(previous)).toBeUndefined();
  });
});

describe('the confirming sign-in (docs/adr/0053)', () => {
  it('asks for the password in spite of an open Keycloak session, and renews its time', async () => {
    const browser = new CookieJar();
    const signInWith = async (action?: 'confirm'): Promise<{ time: number; returnTo: string }> => {
      const { authorizationUrl, loginId } = await auth.startLogin('/account', 'en', action);
      // Fails when Keycloak shows no login form.
      const callback = await keycloak.authorize(
        authorizationUrl.href,
        { username: 'alice', password: keycloak.secrets.testUserPassword },
        auth.redirectUri,
        browser,
      );
      const { sessionId, returnTo } = await auth.finishLogin(callback, loginId, undefined);
      const token = (await auth.currentSession(sessionId))?.accessToken ?? '';
      const claims: unknown = JSON.parse(
        Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
      );
      return { time: z.object({ auth_time: z.number() }).parse(claims).auth_time, returnTo };
    };
    const first = await signInWith();
    expect(first.returnTo).toBe('/account');
    // The claim counts whole seconds.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    // An ordinary login would go straight through: the browser is signed in at Keycloak.
    await expect(signInWith()).rejects.toThrow();
    const second = await signInWith('confirm');
    expect(second.time).toBeGreaterThan(first.time);
    expect(second.returnTo).toBe('/account?two-factor=confirmed');
  });
});

/** Keycloak's login page for a login the BFF started, as a browser receives it. */
async function loginPage(uiLocale?: string): Promise<string> {
  const { authorizationUrl } = await auth.startLogin('/', uiLocale);
  const response = await fetch(authorizationUrl);
  expect(response.status).toBe(200);
  return response.text();
}

describe('the login page (docs/adr/0026)', () => {
  it("uses the app's login theme: its stylesheet after Keycloak's, and its logo", async () => {
    const page = await loginPage('en');
    const sheets = [...page.matchAll(/<link href="([^"]+\.css)" rel="stylesheet"/g)].map(
      (match) => match[1] ?? '',
    );
    const app = sheets.findIndex((href) => href.endsWith('/login/app/css/app.css'));
    expect(app).toBeGreaterThan(sheets.findIndex((href) => href.endsWith('/css/styles.css')));
    expect(sheets.findIndex((href) => href.endsWith('/css/styles.css'))).toBeGreaterThan(-1);
    const css = await fetch(new URL(sheets[app] ?? '', keycloak.baseUrl));
    expect(css.status).toBe(200);
    const text = await css.text();
    expect(text).toContain('--pf-v5-global--primary-color--100: var(--color-primary);');
    const logo = await fetch(
      new URL(sheets[app] ?? '', keycloak.baseUrl).href.replace(/css\/app\.css$/, 'img/logo.svg'),
    );
    expect(logo.status).toBe(200);
    expect(await logo.text()).toContain('<svg');
  });

  // Keycloak's own titles are "Sign in to your account" and "Bei Ihrem Konto anmelden": these
  // shorter ones come from the theme's message files.
  it("shows the login form in the app's language, English or German", async () => {
    const english = await loginPage('en');
    expect(english).toMatch(/<html[^>]* lang="en"/);
    expect(english).toMatch(/id="kc-page-title">(<!--[^>]*-->)?\s*Sign in\s*</);
    const german = await loginPage('de');
    expect(german).toMatch(/<html[^>]* lang="de"/);
    expect(german).toMatch(/id="kc-page-title">(<!--[^>]*-->)?\s*Anmelden\s*</);
    for (const page of [english, german]) expect(page).toMatch(/<form[^>]+id="kc-form-login"/);
  });

  it('asks for a language only when it was given one', async () => {
    const without = await auth.startLogin('/');
    expect(without.authorizationUrl.searchParams.has('ui_locales')).toBe(false);
    const withLocale = await auth.startLogin('/', 'de');
    expect(withLocale.authorizationUrl.searchParams.get('ui_locales')).toBe('de');
  });

  it('falls back to English for a language the realm does not offer', async () => {
    const page = await loginPage('fr');
    expect(page).toMatch(/<html[^>]* lang="en"/);
  });

  it('still signs a user in through the themed form', async () => {
    const { authorizationUrl, loginId } = await auth.startLogin('/account', 'de');
    expect(authorizationUrl.searchParams.get('ui_locales')).toBe('de');
    const callback = await keycloak.authorize(
      authorizationUrl.href,
      { username: 'bob', password: keycloak.secrets.testUserPassword },
      auth.redirectUri,
    );
    const { returnTo } = await auth.finishLogin(callback, loginId, undefined);
    expect(returnTo).toBe('/account');
  });
});

describe('refresh', () => {
  it('refreshes an expiring access token once for concurrent requests', async () => {
    const sessionId = await signIn('alice');
    const before = await store.readSession(sessionId);
    tokenRequests = [];
    clock = 5 * 60 * 1000; // the access token (300 s) has expired
    const results = await Promise.all(
      Array.from({ length: 5 }, () => auth.currentSession(sessionId)),
    );
    expect(tokenRequests).toHaveLength(1);
    const tokens = new Set(results.map((session) => session?.accessToken));
    expect(tokens.size).toBe(1);
    const [refreshed] = tokens;
    expect(typeof refreshed).toBe('string');
    expect(refreshed).not.toBe(before?.accessToken);
    expect((await store.readSession(sessionId))?.accessToken).toBe(refreshed);
    // Keycloak rotates refresh tokens and refuses the old one (realm: revokeRefreshToken).
    expect(await refreshDirectly(before?.refreshToken ?? '')).toBe(400);
  });

  it('does not refresh a token that is still valid', async () => {
    const sessionId = await signIn('alice');
    tokenRequests = [];
    await auth.currentSession(sessionId);
    expect(tokenRequests).toHaveLength(0);
  });

  it('ends the session when Keycloak refuses the refresh token', async () => {
    const sessionId = await signIn('alice');
    const session = await store.readSession(sessionId);
    await oidc.tokenRevocation(identityProvider, session?.refreshToken ?? '', {
      token_type_hint: 'refresh_token',
    });
    clock = 5 * 60 * 1000;
    expect(await auth.currentSession(sessionId)).toBeUndefined();
    expect(await adminClient.exists(sessionKey(sessionId))).toBe(0);
  });

  it('never revives a session that ended during a refresh', async () => {
    const sessionId = await store.createSession(fictionalSession('user-c', 60_000));
    const session = await store.readSession(sessionId);
    if (session === undefined) throw new Error('no session');
    const result = await store.withRefreshLock(sessionId, async (lock) => {
      await store.deleteSession(sessionId);
      return lock.replace(session);
    });
    expect(result).toEqual({ acquired: true, value: 'ended' });
    expect(await adminClient.exists(sessionKey(sessionId))).toBe(0);
  });

  it('lets no request write once its refresh lock has expired', async () => {
    const sessionId = await store.createSession(fictionalSession('user-d', 60_000));
    const session = await store.readSession(sessionId);
    if (session === undefined) throw new Error('no session');
    const result = await store.withRefreshLock(sessionId, async (lock) => {
      await adminClient.set(lockKey(sessionId), 'another-holder'); // expired and taken over
      return [
        await lock.replace({ ...session, accessToken: 'stale-writer' }),
        await lock.end(session),
      ];
    });
    expect(result).toEqual({ acquired: true, value: ['lock-lost', false] });
    expect((await store.readSession(sessionId))?.accessToken).toBe('fictional-access-token');
  });

  it('keeps the session and reports busy when the lock expires during a refresh', async () => {
    const sessionId = await signIn('alice');
    const before = await store.readSession(sessionId);
    clock = 5 * 60 * 1000;
    beforeTokenRequest = async () => {
      await adminClient.set(lockKey(sessionId), 'another-holder');
    };
    await expect(auth.currentSession(sessionId)).rejects.toBeInstanceOf(SessionBusyError);
    expect((await store.readSession(sessionId))?.accessToken).toBe(before?.accessToken);
  });
});

describe('logout and revocation', () => {
  it('ends the session at once and revokes the refresh token at Keycloak', async () => {
    const sessionId = await signIn('alice');
    const session = await store.readSession(sessionId);
    const destination = await auth.logout(sessionId);
    expect(await auth.currentSession(sessionId)).toBeUndefined();
    expect(await adminClient.exists(sessionKey(sessionId))).toBe(0);
    expect(await refreshDirectly(session?.refreshToken ?? '')).toBe(400);
    expect(destination.href.startsWith(`${keycloak.issuer()}/protocol/openid-connect/logout`)).toBe(
      true,
    );
    expect(destination.searchParams.get('post_logout_redirect_uri')).toBe(`${baseUrl.origin}/`);
    expect(destination.searchParams.get('id_token_hint')).toBe(session?.idToken);
  });

  it('sends a browser without a session to the home page', async () => {
    expect((await auth.logout(undefined)).href).toBe(`${baseUrl.origin}/`);
    expect((await auth.logout('unknown-session')).href).toBe(`${baseUrl.origin}/`);
  });

  it("revokes all of a user's sessions at once and leaves other users signed in", async () => {
    const second = await signIn('bob');
    const subject = (await store.readSession(second))?.subject ?? '';
    const third = await signIn('bob');
    const other = await signIn('alice');
    expect(await store.revokeUserSessions(subject)).toBe(2);
    expect(await store.revokeUserSessions(subject)).toBe(0);
    expect(await auth.currentSession(second)).toBeUndefined();
    expect(await auth.currentSession(third)).toBeUndefined();
    expect((await auth.currentSession(other))?.username).toBe('alice');
  });
});
