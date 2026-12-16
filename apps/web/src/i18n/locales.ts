// The locales of the web app. Every locale has the same message keys (test/messages.test.ts).
// A product adds a locale here and a file in messages/.
export const LOCALES = ['en', 'de'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';
