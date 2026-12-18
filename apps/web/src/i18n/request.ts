import { negotiateLocale } from '@workspace/web-core';
import { headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { DEFAULT_LOCALE, LOCALES, type Locale } from './locales.ts';

// next-intl without locale routing (docs/adr/0016): the locale comes from the browser's
// Accept-Language header, so URLs carry the tenant only. Pages are dynamic anyway (they read the
// session), which is what next-intl needs without routing.

const MESSAGES: Record<Locale, () => Promise<{ default: Record<string, unknown> }>> = {
  en: () => import('../../messages/en.json'),
  de: () => import('../../messages/de.json'),
};

export default getRequestConfig(async () => {
  const locale = negotiateLocale((await headers()).get('accept-language'), LOCALES, DEFAULT_LOCALE);
  // The server does not know the browser's time zone: times are shown in UTC, and say so.
  return { locale, timeZone: 'UTC', messages: (await MESSAGES[locale]()).default };
});
