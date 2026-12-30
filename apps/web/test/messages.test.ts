import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { keyDifferences, messageKeys } from '@workspace/web-core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE, LOCALE_FLAGS, LOCALES } from '../src/i18n/locales.ts';

// Every locale has the same message keys as the default locale, and no empty message.

const read = (locale: string): unknown =>
  JSON.parse(
    readFileSync(path.join(import.meta.dirname, '..', 'messages', `${locale}.json`), 'utf8'),
  );

describe('the messages of every locale', () => {
  const reference = read(DEFAULT_LOCALE);

  it.each(LOCALES.filter((locale) => locale !== DEFAULT_LOCALE))(
    '%s has exactly the keys of the default locale',
    (locale) => {
      expect(keyDifferences(reference, read(locale))).toEqual({ missing: [], extra: [] });
    },
  );

  it.each(LOCALES)('%s has no empty message', (locale) => {
    const messages = read(locale);
    const empty = messageKeys(messages).filter((key) => {
      const value = key
        .split('.')
        .reduce<unknown>(
          (node, part) =>
            typeof node === 'object' && node !== null ? Reflect.get(node, part) : undefined,
          messages,
        );
      return typeof value !== 'string' || value.trim() === '';
    });
    expect(empty).toEqual([]);
  });

  // Users read "workspace" (docs/adr/0054); an argument such as {tenant} is not read.
  it.each(LOCALES)('%s never says "tenant"', (locale) => {
    const texts = (node: unknown): string[] =>
      typeof node === 'object' && node !== null
        ? Object.values(node).flatMap(texts)
        : [String(node)];
    const all = texts(read(locale));
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter((text) => /tenant|mandant/i.test(text.replace(/\{\w+/g, '')))).toEqual([]);
  });

  // The language menu (docs/adr/0044) lists LOCALES by their `locales.<code>` names, each language
  // named in itself: so every file names exactly the supported locales, with the same names.
  it.each(LOCALES)('%s names every supported language, each in itself', (locale) => {
    const names: unknown = Reflect.get(read(locale) as object, 'locales');
    const expected: unknown = Reflect.get(reference as object, 'locales');
    expect(names).toEqual(expected);
    expect(Object.keys(names as object).sort()).toEqual([...LOCALES].sort());
  });
});

describe('the flags', () => {
  it('exist for every language (docs/adr/0051)', () => {
    for (const flag of Object.values(LOCALE_FLAGS)) {
      expect(existsSync(path.join(import.meta.dirname, '..', 'public', flag)), flag).toBe(true);
    }
  });
});
