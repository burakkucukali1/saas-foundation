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

/** A base no request has: a value that resolves to another origin cannot be a path of this site. */
const RETURN_BASE = new URL('http://return-to.invalid');

/** The longest way back kept; a longer one goes home rather than failing the request. */
export const MAX_RETURN_TO_LENGTH = 2048;

/**
 * A path on this site, with its query and fragment, to return to after login or a language switch,
 * or `/` (docs/adr/0045). Only a same-origin relative path of at most `MAX_RETURN_TO_LENGTH`
 * characters passes:
 *   - it starts with one `/` and has no backslash (protocol-relative URLs, `/\host`);
 *   - it has no control characters, which URL parsers drop (`/\t/host` would become `//host`);
 *   - resolved, it stays on the same origin and its path does not start with `//`: dot segments
 *     can turn `/.//host` into `//host`, which a later resolution would read as a host.
 * The result is the resolved form, so what the caller redirects to is what was checked.
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (value === null || value === undefined || value.length > MAX_RETURN_TO_LENGTH) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  if (hasControlCharacter(value)) return '/';
  const resolved = new URL(value, RETURN_BASE);
  if (resolved.origin !== RETURN_BASE.origin || resolved.pathname.startsWith('//')) return '/';
  const path = `${resolved.pathname}${resolved.search}${resolved.hash}`;
  // Percent-encoding can make it longer than the value was.
  return path.length > MAX_RETURN_TO_LENGTH ? '/' : path;
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
