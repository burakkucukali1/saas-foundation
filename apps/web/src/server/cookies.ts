// Cookies of the backend-for-frontend. The `__Host-` prefix makes browsers refuse them unless they
// are Secure, have Path=/ and no Domain: no subdomain and no plain-http page can set or shadow them.
// Browsers treat http://localhost as secure, so the same cookies work locally.

export interface CookieNames {
  /** The session id. */
  readonly session: string;
  /** The id of a login that is waiting for Keycloak's redirect back. */
  readonly login: string;
}

export function cookieNames(projectName: string): CookieNames {
  return { session: `__Host-${projectName}-session`, login: `__Host-${projectName}-login` };
}

export interface CookieAttributes {
  readonly httpOnly: true;
  readonly secure: true;
  /** Lax: sent on the top-level redirect back from Keycloak, not on cross-site POSTs. */
  readonly sameSite: 'lax';
  readonly path: '/';
  readonly maxAge?: number;
}

/** Session cookie: no Max-Age, it ends with the browser; the server-side session expires on its own. */
export const SESSION_COOKIE: CookieAttributes = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
};

/** Login cookie: lives as long as the pending login in Redis (session-store.ts). */
export const LOGIN_COOKIE: CookieAttributes = { ...SESSION_COOKIE, maxAge: 10 * 60 };

/** Deletes a cookie: a `__Host-` cookie is only replaced by one with the same attributes. */
export const EXPIRED_COOKIE: CookieAttributes = { ...SESSION_COOKIE, maxAge: 0 };

/**
 * A path on this site to return to after login, or `/`. Refuses absolute and protocol-relative URLs
 * and backslashes (open redirects).
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (value === null || value === undefined) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  // Control characters (tab, newline) are dropped by URL parsers and could turn `/\t/` into `//`.
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return '/';
  }
  return value;
}
