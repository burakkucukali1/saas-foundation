import { readFileSync } from 'node:fs';
import path from 'node:path';
import { keyDifferences, messageKeys } from '@workspace/web-core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE, LOCALES } from '../src/i18n/locales.ts';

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
});
