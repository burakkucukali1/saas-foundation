import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { requestNonce } from '../src/lib/request-nonce.ts';
import {
  contentSecurityPolicy,
  EMPTY_STYLESHEET,
  newNonce,
  SONNER_STYLESHEET,
} from '../src/server/csp.ts';
import {
  hasSmallBody,
  isSameOrigin,
  isSameOriginJson,
  MAX_JSON_BYTES,
} from '../src/server/request-checks.ts';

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

describe('a DELETE', () => {
  it('is accepted from our own origin only', () => {
    expect(isSameOrigin(new Headers({ origin: ORIGIN }), ORIGIN)).toBe(true);
    expect(isSameOrigin(new Headers({ origin: 'http://evil.example.test' }), ORIGIN)).toBe(false);
    expect(isSameOrigin(new Headers(), ORIGIN)).toBe(false);
    expect(isSameOrigin(new Headers({ origin: 'null' }), ORIGIN)).toBe(false);
  });
});

describe('the size of a JSON body', () => {
  it('is accepted up to the limit when declared', () => {
    expect(hasSmallBody(new Headers({ 'content-length': '120' }))).toBe(true);
    expect(hasSmallBody(new Headers({ 'content-length': String(MAX_JSON_BYTES) }))).toBe(true);
  });

  it.each([
    ['over the limit', String(MAX_JSON_BYTES + 1)],
    ['far over the limit', '99999999999999'],
    ['not a number', '12abc'],
    ['negative', '-1'],
  ])('is refused when %s', (_name, length) => {
    expect(hasSmallBody(new Headers({ 'content-length': length }))).toBe(false);
  });

  it('is refused when undeclared, as a chunked body is', () => {
    expect(hasSmallBody(new Headers())).toBe(false);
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

  it('allows three style attributes, of the checkbox and of the tabs, by their hashes only', () => {
    const policy = contentSecurityPolicy({ nonce: 'n0nce', identityProvider, development: false });
    const hashes = [
      'position:absolute;pointer-events:none;opacity:0;margin:0;transform:translateX(-100%)',
      'outline:none',
      'animation-duration:0s',
    ].map((style) => `'sha256-${createHash('sha256').update(style).digest('base64')}'`);
    expect(policy).toContain(`style-src-attr 'unsafe-hashes' ${hashes.join(' ')};`);
    // Style elements still need the nonce, or a hash of csp-toasts.test.ts.
    expect(policy).toContain(
      `style-src 'self' 'nonce-n0nce' ${SONNER_STYLESHEET} ${EMPTY_STYLESHEET};`,
    );
    expect(policy).not.toContain('style-src-elem');
  });

  it('relaxes eval and inline styles only for next dev', () => {
    const policy = contentSecurityPolicy({ nonce: 'n0nce', identityProvider, development: true });
    expect(policy).toContain("'unsafe-eval'");
    expect(policy).toContain("style-src 'self' 'unsafe-inline'");
    // style-src-attr would take precedence over 'unsafe-inline' for attributes and break the overlay.
    expect(policy).not.toContain('style-src-attr');
  });

  it('uses a new 128-bit nonce every time', () => {
    const first = newNonce();
    expect(atob(first)).toHaveLength(16);
    expect(newNonce()).not.toBe(first);
  });

  // The layout passes the nonce to next-themes (docs/adr/0043). On a request the proxy skipped
  // (prefetches), `x-nonce` is whatever the client sent; only the proxy's shape is taken.
  it('takes a request nonce only in the shape the proxy makes', () => {
    for (let round = 0; round < 50; round += 1) {
      const nonce = newNonce();
      expect(requestNonce(nonce)).toBe(nonce);
    }
    for (const sent of [null, '', 'n0nce', '"><script>', `${newNonce()}x`, 'A'.repeat(24)]) {
      expect(requestNonce(sent)).toBeUndefined();
    }
  });
});
