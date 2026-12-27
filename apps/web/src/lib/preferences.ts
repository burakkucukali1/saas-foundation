import { negotiateLocale } from '@workspace/web-core';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '../i18n/locales.ts';

// What a viewer chose for this browser (docs/adr/0025): the language and whether the sidebar is
// collapsed. Each is a cookie of its own, never part of the session: they hold no personal data
// and stay when the viewer signs out. Shared by the server (reading) and the browser (the sidebar).

/** One year: a preference lasts until the viewer changes it or clears the browser's cookies. */
export const PREFERENCE_MAX_AGE = 365 * 24 * 60 * 60;

export interface PreferenceCookieNames {
  readonly locale: string;
  readonly sidebar: string;
}

/** `__Host-` as for the session cookie: only this host, over https (or localhost), can set them. */
export function preferenceCookieNames(projectName: string): PreferenceCookieNames {
  return { locale: `__Host-${projectName}-locale`, sidebar: `__Host-${projectName}-sidebar` };
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && LOCALES.some((locale) => locale === value);
}

/** The viewer's choice first, then the browser's languages, then the default. */
export function chooseLocale(
  chosen: string | undefined,
  acceptLanguage: string | null | undefined,
): Locale {
  if (isLocale(chosen)) return chosen;
  return negotiateLocale(acceptLanguage ?? null, LOCALES, DEFAULT_LOCALE);
}

/** The sidebar is open unless the viewer collapsed it. */
export function isSidebarCollapsed(value: string | undefined): boolean {
  return value === 'collapsed';
}

/** The cookie the browser writes when the viewer opens or collapses the sidebar. */
export function sidebarCookie(name: string, collapsed: boolean): string {
  const value = collapsed ? 'collapsed' : 'open';
  return `${name}=${value}; Path=/; Max-Age=${String(PREFERENCE_MAX_AGE)}; SameSite=Lax; Secure`;
}
