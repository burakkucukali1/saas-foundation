import { describe, expect, it } from 'vitest';
import { loopbackRedirects } from '../src/server/loopback-alias.ts';

describe('loopbackRedirects', () => {
  it('sends 127.0.0.1 to a localhost base URL, path included', () => {
    expect(loopbackRedirects('http://localhost:15000')).toEqual([
      {
        source: '/:path*',
        has: [{ type: 'host', value: String.raw`127\.0\.0\.1` }],
        destination: 'http://localhost:15000/:path*',
        permanent: false,
      },
    ]);
  });

  it('escapes the dots of 127.0.0.1 (Next.js anchors the value; the e2e test checks the real match)', () => {
    const [redirect] = loopbackRedirects('http://localhost:15000');
    const host = new RegExp(`^${redirect?.has[0].value ?? ''}$`);
    expect(host.test('127.0.0.1')).toBe(true);
    expect(host.test('127x0x0x1')).toBe(false);
    expect(host.test('127.0.0.10')).toBe(false);
    expect(host.test('localhost')).toBe(false);
  });

  it('keeps a base URL without a port as it is', () => {
    expect(loopbackRedirects('http://localhost')[0]?.destination).toBe('http://localhost/:path*');
  });

  it('leaves a deployment alone: no redirect unless the base URL is localhost', () => {
    expect(loopbackRedirects('https://app.example.test')).toEqual([]);
    expect(loopbackRedirects('http://127.0.0.1:15000')).toEqual([]);
    expect(loopbackRedirects(undefined)).toEqual([]);
    expect(loopbackRedirects('not a url')).toEqual([]);
  });
});
