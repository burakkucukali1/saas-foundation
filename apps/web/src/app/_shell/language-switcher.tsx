'use client';

import { Button, Label, NativeSelect, NativeSelectOption } from '@workspace/ui';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { LOCALES } from '../../i18n/locales.ts';

/**
 * The header's language choice: a plain form to POST /preferences/locale, so it works without
 * JavaScript, and back to the page it was sent from. Each language is named in itself.
 *
 * Picking a language applies it at once (docs/adr/0040). From the keyboard, the arrow keys only move
 * the choice (in some browsers each press is a change), and Enter or the button applies it.
 */
export function LanguageSwitcher(): ReactNode {
  const t = useTranslations('layout');
  const names = useTranslations('locales');
  const locale = useLocale();
  const pathname = usePathname();
  const id = useId();
  const fromKeyboard = useRef(false);
  // Until React has attached the handlers below, picking does nothing; the button still works.
  // `data-ready` says they are attached (the e2e tests wait for it).
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLSelectElement>): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
      return;
    }
    fromKeyboard.current = event.key !== 'Tab';
  }

  return (
    <form method="post" action="/preferences/locale" className="flex items-center gap-2">
      <Label htmlFor={id} className="sr-only">
        {t('language')}
      </Label>
      <NativeSelect
        id={id}
        name="locale"
        size="sm"
        data-ready={ready ? 'true' : undefined}
        defaultValue={locale}
        onKeyDown={onKeyDown}
        onPointerDown={() => {
          fromKeyboard.current = false;
        }}
        onChange={(event) => {
          if (!fromKeyboard.current && event.currentTarget.value !== locale) {
            event.currentTarget.form?.requestSubmit();
          }
        }}
      >
        {LOCALES.map((each) => (
          <NativeSelectOption key={each} value={each} lang={each}>
            {names(each)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <input type="hidden" name="returnTo" value={pathname} />
      <Button type="submit" variant="outline" size="sm">
        {t('changeLanguage')}
      </Button>
    </form>
  );
}
