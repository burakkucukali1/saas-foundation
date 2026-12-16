import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, newNonce } from '../src/server/csp.ts';
import { isSameOriginJson } from '../src/server/request-checks.ts';

const ORIGIN = 'http://localhost:15000';

describe('a state-changing request', () => {
  it('is accepted from our own origin as JSON', () => {
    const headers = new Headers({ origin: ORIGIN, 'content-type': 'application/json' });
    expect(isSameOriginJson(headers, ORIGIN)).toBe(true);
    headers.set('content-type', 'application/json; charset=utf-8');
    expect(isSameOriginJson(headers, ORIGIN)).toBe(true);
  });

  it.each([
    ['another origin', { origin: 'http://evil.example.test', 'content-type': 'application/json' }],
    ['no origin', { 'content-type': 'application/json' }],
    ['a form', { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }],
    ['plain text', { origin: ORIGIN, 'content-type': 'text/plain' }],
    ['a look-alike type', { origin: ORIGIN, 'content-type': 'application/jsonp' }],
  ])('is refused with %s', (_name, values) => {
    expect(isSameOriginJson(new Headers(values), ORIGIN)).toBe(false);
  });
});

describe('the Content-Security-Policy', () => {
  const identityProvider = new URL('http://localhost:15080/realms/example-product');

  it('runs only scripts with the nonce, and allows no plugins, framing or foreign forms', () => {
    const policy = contentSecurityPolicy({ nonce: 'n0nce', identityProvider, development: false });
    expect(policy).toContain("script-src 'self' 'nonce-n0nce' 'strict-dynamic'");
    expect(policy).not.toContain('unsafe-eval');
    expect(policy).not.toContain('unsafe-inline');
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("form-action 'self' http://localhost:15080;");
  });

  it('relaxes eval and inline styles only for next dev', () => {
    const policy = contentSecurityPolicy({ nonce: 'n0nce', identityProvider, development: true });
    expect(policy).toContain("'unsafe-eval'");
    expect(policy).toContain("style-src 'self' 'unsafe-inline'");
  });

  it('uses a new 128-bit nonce every time', () => {
    const first = newNonce();
    expect(atob(first)).toHaveLength(16);
    expect(newNonce()).not.toBe(first);
  });
});
