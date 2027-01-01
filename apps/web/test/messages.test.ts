import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { keyDifferences, messageKeys } from '@workspace/web-core';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE, LOCALE_FLAGS, LOCALES } from '../src/i18n/locales.ts';

// The language rule (docs/adr/0056): every locale has the same message keys as the default locale,
// with the same arguments, and no empty message. The emails and Keycloak's pages have the same tests
// where they live: services/notification/test/domain.test.ts, packages/email-layout/test/keycloak.test.ts
// and tooling/scripts/test/keycloak-theme.test.ts.

const read = (locale: string): unknown =>
  JSON.parse(
    readFileSync(path.join(import.meta.dirname, '..', 'messages', `${locale}.json`), 'utf8'),
  );

const messageAt = (messages: unknown, key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null ? Reflect.get(node, part) : undefined,
      messages,
    );

/** The arguments of a message with their types, such as `count:plural, name:`. */
const argumentsOf = (message: unknown): string =>
  [
    ...new Set(
      [...String(message).matchAll(/\{(\w+)(?:,\s*(\w+))?[,}]/g)].map(
        ([, name = '', type = '']) => `${name}:${type}`,
      ),
    ),
  ]
    .sort()
    .join(', ');

/** A number for every argument of a message: it reads the same in every language. */
const valuesFor = (message: unknown): Record<string, number> =>
  Object.fromEntries(
    [...String(message).matchAll(/\{(\w+)[,}]/g)].map(([, name = '']) => [name, 42]),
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
      const value = messageAt(messages, key);
      return typeof value !== 'string' || value.trim() === '';
    });
    expect(empty).toEqual([]);
  });

  // A text that lost its {name} reads well and says nothing: nobody would notice it.
  it.each(LOCALES)('%s uses the arguments of the default locale in every message', (locale) => {
    const messages = read(locale);
    const differing = messageKeys(reference).filter(
      (key) => argumentsOf(messageAt(messages, key)) !== argumentsOf(messageAt(reference, key)),
    );
    expect(differing).toEqual([]);
  });

  // An apostrophe before a brace, easily written in Turkish, makes the argument plain text; a
  // plural without "other" breaks the message. Only formatting it shows either.
  it.each(LOCALES)('%s has only messages that can be formatted, arguments included', (locale) => {
    const messages = read(locale) as AbstractIntlMessages;
    const translate = createTranslator({
      locale,
      messages,
      onError: (error) => {
        throw error;
      },
    }) as unknown as (key: string, values: Record<string, number>) => string;
    for (const key of messageKeys(messages)) {
      const values = valuesFor(messageAt(messages, key));
      const text = translate(key, values);
      expect(text, key).not.toMatch(/[{}]/);
      if (Object.keys(values).length > 0) expect(text, key).toContain('42');
    }
  });

  // Users read "workspace" (docs/adr/0054); an argument such as {tenant} is not read.
  it.each(LOCALES)('%s never says "tenant"', (locale) => {
    const texts = (node: unknown): string[] =>
      typeof node === 'object' && node !== null
        ? Object.values(node).flatMap(texts)
        : [String(node)];
    const all = texts(read(locale));
    expect(all.length).toBeGreaterThan(100);
    expect(all.filter((text) => /tenant|mandant|kiracı/i.test(text.replace(/\{\w+/g, '')))).toEqual(
      [],
    );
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
