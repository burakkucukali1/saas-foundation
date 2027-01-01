import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { chooseLocale, preferenceCookieNames } from '../lib/preferences.ts';
import { readProxyConfig } from '../server/config.ts';
import type { Locale } from './locales.ts';

// next-intl without locale routing (docs/adr/0016): URLs carry the tenant only. The locale is the
// viewer's choice from the language switcher (a cookie, docs/adr/0025), else the browser's
// Accept-Language header. Pages are dynamic anyway (they read the session), which is what
// next-intl needs without routing.

const MESSAGES: Record<Locale, () => Promise<{ default: Record<string, unknown> }>> = {
  en: () => import('../../messages/en.json'),
  de: () => import('../../messages/de.json'),
  tr: () => import('../../messages/tr.json'),
};

export default getRequestConfig(async () => {
  // The project name as the proxy reads it: this path needs no secrets, unlike webRuntime().
  const names = preferenceCookieNames(readProxyConfig(process.env).projectName);
  const locale = chooseLocale(
    (await cookies()).get(names.locale)?.value,
    (await headers()).get('accept-language'),
  );
  // The server does not know the browser's time zone: times are shown in UTC, and say so.
  return { locale, timeZone: 'UTC', messages: (await MESSAGES[locale]()).default };
});
