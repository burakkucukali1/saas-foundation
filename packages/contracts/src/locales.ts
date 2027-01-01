// The languages a name exists in when its users write it once per language: a role's (docs/adr/0060).
// The app's languages (docs/adr/0056); the first is the default, which a missing name falls back to.
// A new one also needs the unique index of the access service's `roles` table.
export const LOCALES = ['en', 'de', 'tr'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = LOCALES[0];
