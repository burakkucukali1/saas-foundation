import { describe, expect, it } from 'vitest';
import { deriveSessionKey, seal, unseal } from '../src/server/session-crypto.ts';

const secret = 'fictional-session-secret-0123456789abcdef';
const key = deriveSessionKey(secret, 'example-product');
const redisKey = 'example-product:web:session:abc';

describe('session encryption', () => {
  it('opens what it sealed, for the same key and Redis key', () => {
    const sealed = seal(key, '{"accessToken":"fictional"}', redisKey);
    expect(unseal(key, sealed, redisKey)).toBe('{"accessToken":"fictional"}');
  });

  it('does not store the plaintext', () => {
    const sealed = seal(key, 'fictional-refresh-token', redisKey);
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+$/);
    expect(sealed).not.toContain('fictional');
    expect(Buffer.from(sealed.split('.')[2] ?? '', 'base64url').toString()).not.toContain(
      'fictional',
    );
  });

  it('uses a new IV each time', () => {
    expect(seal(key, 'same', redisKey)).not.toBe(seal(key, 'same', redisKey));
  });

  it('refuses a value moved to another Redis key', () => {
    const sealed = seal(key, 'data', redisKey);
    expect(unseal(key, sealed, 'example-product:web:session:other')).toBeUndefined();
  });

  it('refuses another key: other secret or other project', () => {
    const sealed = seal(key, 'data', redisKey);
    expect(
      unseal(deriveSessionKey(`${secret}x`, 'example-product'), sealed, redisKey),
    ).toBeUndefined();
    expect(unseal(deriveSessionKey(secret, 'other-product'), sealed, redisKey)).toBeUndefined();
  });

  it('refuses tampered and malformed values', () => {
    const sealed = seal(key, 'data', redisKey);
    const [format, iv, body = ''] = sealed.split('.');
    const bytes = Buffer.from(body, 'base64url');
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    expect(
      unseal(key, `${String(format)}.${String(iv)}.${bytes.toString('base64url')}`, redisKey),
    ).toBeUndefined();
    for (const value of [
      '',
      'v1',
      'v1..',
      `v2.${String(iv)}.${body}`,
      `${sealed}.extra`,
      'v1.AAAA.AAAA',
    ]) {
      expect(unseal(key, value, redisKey)).toBeUndefined();
    }
  });
});
