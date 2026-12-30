import { describe, expect, it } from 'vitest';
import {
  FULL_NAME_MAX,
  joinName,
  nameProblem,
  passwordResetRequestSchema,
  profileUpdateSchema,
  splitName,
} from '../src/lib/profile.ts';

describe('a full name', () => {
  it.each([
    ['Alice Example', 'Alice', 'Example'],
    ['  Anna  Maria   Muster ', 'Anna Maria', 'Muster'],
    ['Alice', 'Alice', ''],
  ])('%j splits at its last space, and joins to the same name again', (name, first, last) => {
    expect(splitName(name)).toEqual({ firstName: first, lastName: last });
    expect(joinName(first, last)).toBe(name.trim().replace(/\s+/g, ' '));
  });

  it('is empty for an account without names', () => {
    expect(joinName(undefined, undefined)).toBe('');
    expect(joinName(undefined, 'Example')).toBe('Example');
  });

  it('may have accents, hyphens, apostrophes and full stops of any language', () => {
    for (const name of [
      'Zoë Müller-Lüdenscheidt',
      "Sinéad O'Example",
      'J. R. Muster',
      '山田 太郎',
    ]) {
      expect(nameProblem(name), name).toBeUndefined();
    }
  });

  it('is refused when empty, too long, or with characters no name has', () => {
    expect(nameProblem('  ')).toBe('empty');
    expect(nameProblem('a'.repeat(FULL_NAME_MAX))).toBeUndefined();
    expect(nameProblem('a'.repeat(FULL_NAME_MAX + 1))).toBe('long');
    for (const name of ['<b>Alice</b>', 'Alice\u0000', 'Alice \u202eelpmaxE', 'a\\b', '50%']) {
      expect(nameProblem(name), JSON.stringify(name)).toBe('characters');
    }
  });
});

describe('what the browser may send about the account', () => {
  it('is a name, tidied, and nothing else: no email address, no username', () => {
    expect(profileUpdateSchema.parse({ name: ' Alice   Example ' })).toEqual({
      name: 'Alice Example',
    });
    expect(profileUpdateSchema.safeParse({ name: ' ' }).success).toBe(false);
    for (const extra of [{ email: 'mallory@example.test' }, { username: 'mallory' }]) {
      expect(profileUpdateSchema.safeParse({ name: 'Alice', ...extra }).success).toBe(false);
    }
  });

  it('is only the language, for the password email', () => {
    expect(passwordResetRequestSchema.safeParse({ locale: 'de' }).success).toBe(true);
    expect(passwordResetRequestSchema.safeParse({ locale: 'fr' }).success).toBe(false);
    expect(
      passwordResetRequestSchema.safeParse({ locale: 'de', email: 'mallory@example.test' }).success,
    ).toBe(false);
  });
});
