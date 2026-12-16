import { describe, expect, it } from 'vitest';
import { keyDifferences, messageKeys, negotiateLocale } from '../src/i18n.ts';

const SUPPORTED = ['en', 'de'] as const;

describe('negotiateLocale', () => {
  it('takes the supported locale the browser ranks highest', () => {
    expect(negotiateLocale('fr;q=0.9, de;q=0.8, en;q=0.5', SUPPORTED, 'en')).toBe('de');
    expect(negotiateLocale('de-AT, en;q=0.5', SUPPORTED, 'en')).toBe('de');
  });

  it('falls back to the default for a missing, unknown or malformed header', () => {
    expect(negotiateLocale(null, SUPPORTED, 'en')).toBe('en');
    expect(negotiateLocale('fr, it', SUPPORTED, 'en')).toBe('en');
    expect(negotiateLocale('de;q=0', SUPPORTED, 'en')).toBe('en');
    expect(negotiateLocale(';;;,,,', SUPPORTED, 'en')).toBe('en');
  });
});

describe('message keys', () => {
  it('lists nested keys as dotted paths', () => {
    expect(messageKeys({ a: { b: 'x', c: 'y' }, d: 'z' })).toEqual(['a.b', 'a.c', 'd']);
  });

  it('reports keys missing from or extra in another locale', () => {
    expect(keyDifferences({ a: { b: 'x' }, c: 'y' }, { a: { b: 'x', e: 'w' } })).toEqual({
      missing: ['c'],
      extra: ['a.e'],
    });
  });
});
