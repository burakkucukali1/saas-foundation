import { NextResponse } from 'next/server';
import { describe, expect, it } from 'vitest';
import {
  cookieNames,
  EXPIRED_COOKIE,
  LOGIN_COOKIE,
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

describe('return path after login', () => {
  it.each(['/', '/account', '/account?tab=1#top'])('keeps a local path: %s', (path) => {
    expect(safeReturnTo(path)).toBe(path);
  });

  it.each([
    null,
    undefined,
    '',
    'account',
    'https://evil.example.test/',
    '//evil.example.test/',
    '/\\evil.example.test',
    '/\t/evil.example.test',
    '/\n/evil.example.test',
  ])('falls back to / for %j', (value) => {
    expect(safeReturnTo(value)).toBe('/');
  });
});
