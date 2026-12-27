'use client';

import { Button, Label, Select } from '@workspace/ui';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { LOCALES } from '../../i18n/locales.ts';

/**
 * The header's language choice: a plain form to POST /preferences/locale, so it works without
 * JavaScript, and back to the page it was sent from. Each language is named in itself.
 */
export function LanguageSwitcher(): ReactNode {
  const t = useTranslations('layout');
  const names = useTranslations('locales');
  const locale = useLocale();
  const pathname = usePathname();
  const id = useId();
  return (
    <form method="post" action="/preferences/locale" className="flex items-center gap-2">
      <Label htmlFor={id} className="sr-only">
        {t('language')}
      </Label>
      <Select id={id} name="locale" defaultValue={locale} className="h-8 w-auto text-sm">
        {LOCALES.map((each) => (
          <option key={each} value={each} lang={each}>
            {names(each)}
          </option>
        ))}
      </Select>
      <input type="hidden" name="returnTo" value={pathname} />
      <Button type="submit" variant="secondary" size="sm">
        {t('changeLanguage')}
      </Button>
    </form>
  );
}
