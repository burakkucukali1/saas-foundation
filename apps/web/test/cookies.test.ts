import { NextResponse } from 'next/server';
import { describe, expect, it } from 'vitest';
import {
  cookieNames,
  EXPIRED_COOKIE,
  LOGIN_COOKIE,
  MAX_RETURN_TO_LENGTH,
  safeReturnTo,
  SESSION_COOKIE,
} from '../src/server/cookies.ts';

function setCookieHeader(name: string, value: string, attributes: typeof SESSION_COOKIE): string {
  const response = NextResponse.next();
  response.cookies.set(name, value, attributes);
  return response.headers.get('set-cookie') ?? '';
}

describe('session cookie', () => {
  it('is named __Host-<project>-session', () => {
    expect(cookieNames('example-product')).toEqual({
      session: '__Host-example-product-session',
      login: '__Host-example-product-login',
    });
  });

  it('is HttpOnly, Secure, SameSite=Lax, Path=/ and has no Domain', () => {
    const header = setCookieHeader('__Host-example-product-session', 'id', SESSION_COOKIE);
    const parts = header.split(/;\s*/).map((part) => part.toLowerCase());
    expect(parts).toEqual(expect.arrayContaining(['httponly', 'secure', 'samesite=lax', 'path=/']));
    expect(header.toLowerCase()).not.toContain('domain=');
    expect(header.toLowerCase()).not.toContain('max-age');
  });

  it.each([
    ['login', LOGIN_COOKIE],
    ['deletion', EXPIRED_COOKIE],
  ])('%s cookie has the same __Host- attributes', (_name, attributes) => {
    const parts = setCookieHeader('__Host-example-product-login', 'v', attributes)
      .split(/;\s*/)
      .map((part) => part.toLowerCase());
    expect(parts).toEqual(expect.arrayContaining(['httponly', 'secure', 'samesite=lax', 'path=/']));
    expect(parts.some((part) => part.startsWith('domain='))).toBe(false);
  });

  it('login cookie expires with the pending login; deleting keeps the __Host- attributes', () => {
    expect(setCookieHeader('n', 'v', LOGIN_COOKIE).toLowerCase()).toContain('max-age=600');
    const deleted = setCookieHeader(
      '__Host-example-product-session',
      '',
      EXPIRED_COOKIE,
    ).toLowerCase();
    expect(deleted).toContain('max-age=0');
    expect(deleted).toContain('secure');
    expect(deleted).toContain('path=/');
  });
});

describe('return path after login or a language switch', () => {
  it.each([
    '/',
    '/account',
    '/account?tab=1#top',
    '/invitations/accept?token=fictional-token_123-abc',
    '/t/north?from=a&to=b',
    // Encoded characters stay encoded: no header can be split, no host can appear.
    '/x?next=%0d%0aSet-Cookie:%20a=b',
    '/%2F%2Fevil.example.test',
  ])('keeps a local path with its query: %s', (path) => {
    expect(safeReturnTo(path)).toBe(path);
  });

  it('returns the resolved path, so what is redirected to is what was checked', () => {
    expect(safeReturnTo('/a/../account?tab=1')).toBe('/account?tab=1');
    expect(safeReturnTo('/a b')).toBe('/a%20b');
  });

  it.each([
    null,
    undefined,
    '',
    'account',
    '?token=x',
    'https://evil.example.test/',
    'javascript:alert(1)',
    'data:text/html,x',
    '//evil.example.test/',
    '///evil.example.test/',
    '/\\evil.example.test',
    '/\\/evil.example.test',
    '/\t/evil.example.test',
    '/\n/evil.example.test',
    '/\r\nSet-Cookie: a=b',
    '/\u0000evil',
    '/\u007f/evil.example.test',
    // Dot segments that resolve to a protocol-relative path.
    '/.//evil.example.test',
    '/a/..//evil.example.test',
    '/./%2e//evil.example.test',
  ])('falls back to / for %j', (value) => {
    expect(safeReturnTo(value)).toBe('/');
  });

  it('keeps a path of the longest length, and sends a longer one home', () => {
    const longest = `/${'a'.repeat(MAX_RETURN_TO_LENGTH - 1)}`;
    expect(safeReturnTo(longest)).toBe(longest);
    expect(safeReturnTo(`${longest}a`)).toBe('/');
  });

  it('measures the length once encoded: a short value that encodes long goes home', () => {
    const wide = `/${'é'.repeat(MAX_RETURN_TO_LENGTH / 4)}`;
    expect(wide.length).toBeLessThan(MAX_RETURN_TO_LENGTH);
    expect(safeReturnTo(wide)).toBe('/');
  });
});
