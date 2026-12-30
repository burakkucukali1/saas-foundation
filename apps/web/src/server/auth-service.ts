import type { Logger } from '@workspace/logger';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { twoFactorResult, withTwoFactorResult, type TwoFactorAction } from '../lib/two-factor.ts';
import { isLocalHttp } from './config.ts';
import { safeReturnTo } from './cookies.ts';
import type { RefreshLock, SessionData, SessionStore } from './session-store.ts';

// Login, session, refresh and logout of the backend-for-frontend (docs/adr/0009). The browser
// never sees a token: it holds an opaque session id, and this service keeps the tokens in the
// session store and talks to Keycloak (authorization code flow with PKCE, confidential client).

/** Refresh this long before the access token expires, so it is still valid when it is used. */
export const REFRESH_MARGIN_MS = 30_000;
/**
 * How long a request waits for another request's refresh of the same session: longer than the
 * Keycloak timeout (10 s), shorter than the refresh lock (session-store.ts).
 */
const REFRESH_WAIT_MS = 15_000;
const REFRESH_POLL_MS = 100;
/** Fallback when Keycloak sends no refresh token lifetime (refresh_expires_in 0: offline token). */
const DEFAULT_REFRESH_LIFETIME_S = 30 * 60;

export class LoginError extends Error {
  readonly reason: 'no-pending-login' | 'rejected' | 'incomplete-response';

  constructor(reason: LoginError['reason'], options?: ErrorOptions) {
    super(`login failed: ${reason}`, options);
    this.name = 'LoginError';
    this.reason = reason;
  }
}

/**
 * Keycloak's page for an action (its application-initiated actions), or for `confirm` a sign-in
 * that an open Keycloak session does not answer by itself (docs/adr/0053).
 */
const ACTION_PARAMETERS: Readonly<Record<TwoFactorAction, Readonly<Record<string, string>>>> = {
  setup: { kc_action: 'CONFIGURE_TOTP' },
  'recovery-codes': { kc_action: 'CONFIGURE_RECOVERY_AUTHN_CODES' },
  confirm: { max_age: '0' },
};

/** Another request is refreshing the session and did not finish in time; try again. */
export class SessionBusyError extends Error {
  constructor() {
    super('session refresh in progress');
    this.name = 'SessionBusyError';
  }
}

export interface IdentityProviderOptions {
  readonly issuer: URL;
  readonly clientId: string;
  readonly clientSecret: string;
}

/** Reads Keycloak's discovery document. Plain http is allowed for a local issuer only. */
export async function discoverIdentityProvider(
  options: IdentityProviderOptions,
): Promise<oidc.Configuration> {
  return oidc.discovery(
    options.issuer,
    options.clientId,
    options.clientSecret,
    oidc.ClientSecretPost(options.clientSecret),
    {
      timeout: 10,
      // Marked deprecated by openid-client only to stand out: needed for the local http Keycloak,
      // and isLocalHttp limits it to this machine.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      ...(isLocalHttp(options.issuer) ? { execute: [oidc.allowInsecureRequests] } : {}),
    },
  );
}

export interface AuthServiceOptions {
  readonly identityProvider: oidc.Configuration;
  readonly store: SessionStore;
  readonly baseUrl: URL;
  readonly logger: Logger;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface StartedLogin {
  readonly authorizationUrl: URL;
  /** Value of the login cookie; binds Keycloak's redirect back to this browser. */
  readonly loginId: string;
}

export interface FinishedLogin {
  readonly sessionId: string;
  readonly returnTo: string;
}

export interface AuthService {
  readonly redirectUri: string;
  /**
   * Starts a login. `uiLocale` is the app's language: Keycloak's login page uses it (OpenID
   * Connect `ui_locales`), so the viewer signs in in the language they were reading. With an
   * `action` the user also does that at Keycloak, and `returnTo` gets its result.
   */
  startLogin(
    returnTo: string | null | undefined,
    uiLocale?: string,
    action?: TwoFactorAction,
  ): Promise<StartedLogin>;
  /**
   * Checks Keycloak's redirect back (state, PKCE, ID token with nonce), creates a session and ends
   * the browser's previous one.
   */
  finishLogin(
    callbackUrl: URL,
    loginId: string | undefined,
    previousSessionId: string | undefined,
  ): Promise<FinishedLogin>;
  /** The session with a valid access token, refreshed when needed; undefined when there is none. */
  currentSession(sessionId: string | undefined): Promise<SessionData | undefined>;
  /** Ends the session at once and returns where to send the browser (Keycloak's logout). */
  logout(sessionId: string | undefined): Promise<URL>;
}

const refreshLifetime = z.number().int().nonnegative();
const idClaims = z.object({ sub: z.string().min(1), preferred_username: z.string().optional() });

function isInvalidGrant(error: unknown): boolean {
  return error instanceof oidc.ResponseBodyError && error.error === 'invalid_grant';
}

export function createAuthService(options: AuthServiceOptions): AuthService {
  const { identityProvider, store, baseUrl, logger } = options;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const redirectUri = new URL('/auth/callback', baseUrl).href;
  const home = new URL('/', baseUrl);

  /** Token lifetimes as epoch milliseconds, from a token response received at `receivedAt`. */
  function expiries(
    tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers,
    receivedAt: number,
  ): Pick<SessionData, 'accessTokenExpiresAt' | 'refreshTokenExpiresAt'> {
    const parsed = refreshLifetime.safeParse(tokens['refresh_expires_in']);
    const refreshSeconds =
      parsed.success && parsed.data > 0 ? parsed.data : DEFAULT_REFRESH_LIFETIME_S;
    return {
      accessTokenExpiresAt: receivedAt + (tokens.expiresIn() ?? 0) * 1000,
      refreshTokenExpiresAt: receivedAt + refreshSeconds * 1000,
    };
  }

  const isFresh = (data: SessionData): boolean =>
    data.accessTokenExpiresAt - now() > REFRESH_MARGIN_MS;

  /** Revokes a refresh token at Keycloak; failures are logged, the caller goes on. */
  async function revokeRefreshToken(refreshToken: string): Promise<void> {
    try {
      await oidc.tokenRevocation(identityProvider, refreshToken, {
        token_type_hint: 'refresh_token',
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.name : 'unknown' },
        'refresh token revocation failed',
      );
    }
  }

  /**
   * Refreshes while holding the session's lock. Undefined if the session ended meanwhile or
   * Keycloak refused the refresh token.
   */
  async function refresh(sessionId: string, lock: RefreshLock): Promise<SessionData | undefined> {
    const current = await store.readSession(sessionId);
    if (current === undefined || isFresh(current)) return current;
    const receivedAt = now();
    let tokens: Awaited<ReturnType<typeof oidc.refreshTokenGrant>>;
    try {
      tokens = await oidc.refreshTokenGrant(identityProvider, current.refreshToken);
    } catch (error) {
      if (!isInvalidGrant(error)) throw error;
      // The Keycloak session ended (logout elsewhere, expiry, an administrator): end ours too.
      await lock.end(current);
      logger.info('session ended: refresh token refused');
      return undefined;
    }
    const updated: SessionData = {
      ...current,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? current.refreshToken,
      idToken: tokens.id_token ?? current.idToken,
      ...expiries(tokens, receivedAt),
    };
    const outcome = await lock.replace(updated);
    if (outcome === 'replaced') return updated;
    // Not stored (logged out meanwhile, or the lock expired): the new refresh token must not live on.
    if (tokens.refresh_token !== undefined) await revokeRefreshToken(tokens.refresh_token);
    if (outcome === 'ended') return undefined;
    throw new SessionBusyError();
  }

  return {
    redirectUri,

    async startLogin(returnTo, uiLocale, action) {
      const codeVerifier = oidc.randomPKCECodeVerifier();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const loginId = await store.savePendingLogin({
        state,
        nonce,
        codeVerifier,
        returnTo: safeReturnTo(returnTo),
        ...(action === undefined ? {} : { action }),
      });
      const authorizationUrl = oidc.buildAuthorizationUrl(identityProvider, {
        redirect_uri: redirectUri,
        scope: 'openid',
        response_type: 'code',
        code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: 'S256',
        state,
        nonce,
        ...(uiLocale === undefined ? {} : { ui_locales: uiLocale }),
        ...(action === undefined ? {} : ACTION_PARAMETERS[action]),
      });
      return { authorizationUrl, loginId };
    },

    async finishLogin(callbackUrl, loginId, previousSessionId) {
      const pending = loginId === undefined ? undefined : await store.takePendingLogin(loginId);
      if (pending === undefined) throw new LoginError('no-pending-login');
      const receivedAt = now();
      let tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>;
      try {
        tokens = await oidc.authorizationCodeGrant(identityProvider, callbackUrl, {
          pkceCodeVerifier: pending.codeVerifier,
          expectedState: pending.state,
          expectedNonce: pending.nonce,
          idTokenExpected: true,
        });
      } catch (error) {
        throw new LoginError('rejected', { cause: error });
      }
      const claims = idClaims.safeParse(tokens.claims());
      if (!claims.success || tokens.refresh_token === undefined || tokens.id_token === undefined) {
        throw new LoginError('incomplete-response');
      }
      // A login always gets a new session id (no session fixation); the old session ends.
      if (previousSessionId !== undefined) await store.deleteSession(previousSessionId);
      const sessionId = await store.createSession({
        subject: claims.data.sub,
        username: claims.data.preferred_username ?? '',
        idToken: tokens.id_token,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        createdAt: receivedAt,
        ...expiries(tokens, receivedAt),
      });
      const { action, returnTo } = pending;
      if (action === undefined) return { sessionId, returnTo };
      const result = twoFactorResult(action, callbackUrl.searchParams.get('kc_action_status'));
      return { sessionId, returnTo: withTwoFactorResult(returnTo, result) };
    },

    async currentSession(sessionId) {
      if (sessionId === undefined) return undefined;
      const data = await store.readSession(sessionId);
      if (data === undefined || isFresh(data)) return data;

      const result = await store.withRefreshLock(sessionId, (lock) => refresh(sessionId, lock));
      if (result.acquired) return result.value;
      // Another request is refreshing this session: wait for its result instead of racing it.
      for (let waited = 0; waited < REFRESH_WAIT_MS; waited += REFRESH_POLL_MS) {
        await sleep(REFRESH_POLL_MS);
        const latest = await store.readSession(sessionId);
        if (latest === undefined || isFresh(latest)) return latest;
      }
      throw new SessionBusyError();
    },

    async logout(sessionId) {
      const data = sessionId === undefined ? undefined : await store.deleteSession(sessionId);
      if (data === undefined) return home;
      // The local session is gone already; Keycloak's own logout below ends the rest.
      await revokeRefreshToken(data.refreshToken);
      return oidc.buildEndSessionUrl(identityProvider, {
        id_token_hint: data.idToken,
        post_logout_redirect_uri: home.href,
      });
    },
  };
}
