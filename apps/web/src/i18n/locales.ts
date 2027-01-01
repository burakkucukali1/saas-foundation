// The locales of the web app. Every locale has the same message keys (test/messages.test.ts).
// A product adds a locale here and a file in messages/.
export const LOCALES = ['en', 'de', 'tr'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

/**
 * The flag beside each language (docs/adr/0051), from public/flags. A flag is a country's, not a
 * language's, so each is a choice: English has the United Kingdom's, German has Germany's,
 * Turkish has Turkey's.
 */
export const LOCALE_FLAGS: Readonly<Record<Locale, `/flags/${string}.svg`>> = {
  en: '/flags/gb.svg',
  de: '/flags/de.svg',
  tr: '/flags/tr.svg',
};
