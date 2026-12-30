import { describe, expect, it } from 'vitest';
import { initialsOf } from '../src/lib/initials.ts';

describe('the initials of a name', () => {
  it.each([
    ['Alice Example', 'AE'],
    ['Bob Maria Müller-Example', 'BM'],
    ['alice', 'A'],
    ['North (e2e)', 'N'],
    ['  élan   vital ', 'ÉV'],
    ['7 Seas', '7S'],
    ['𝒜lpha', '𝒜'],
    ['', '?'],
    ['(&)', '?'],
  ])('of "%s" are "%s"', (name, initials) => {
    expect(initialsOf(name)).toBe(initials);
  });
});
