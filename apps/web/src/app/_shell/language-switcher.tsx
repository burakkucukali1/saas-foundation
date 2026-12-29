'use client';

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Label,
  NativeSelect,
  NativeSelectOption,
} from '@workspace/ui';
import { Languages } from 'lucide-react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { LOCALES } from '../../i18n/locales.ts';

/**
 * The header's language choice (docs/adr/0044): shadcn/ui's DropdownMenu behind a button with the
 * language icon and the current language's name, and a radio group of the languages, each named in
 * itself and marked with its `lang`. No flags: a flag is a country, not a language.
 *
 * Picking a language applies it (docs/adr/0040): the menu submits a plain form to POST
 * /preferences/locale, which sets the cookie and sends the viewer back to this page, so the server
 * renders it again in the new language. From the keyboard, Enter or Space opens the menu, the arrow
 * keys move without applying anything, Enter picks, and Escape closes.
 *
 * Without JavaScript the menu cannot open, so its button is not shown (`noscript:`, docs/adr/0046);
 * the same form with a select and a button, inside `<noscript>`, does the job there.
 *
 * Both forms send this page's path with its query string (docs/adr/0045), so an invitation link
 * keeps its token; the server accepts it only as a same-origin relative path.
 *
 * `modal={false}`, as for the theme menu: a modal menu locks scrolling with a style element of its
 * own, which the Content-Security-Policy refuses.
 */
export function LanguageSwitcher(): ReactNode {
  const t = useTranslations('layout');
  const names = useTranslations('locales');
  const locale = useLocale();
  const returnTo = useReturnTo();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const choice = useRef<HTMLInputElement>(null);
  // Until React has attached the handlers, the button does nothing; `data-ready` says they are
  // attached (the e2e tests wait for it).
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);

  function apply(next: string): void {
    if (next === locale || form.current === null || choice.current === null) return;
    choice.current.value = next;
    form.current.requestSubmit();
  }

  return (
    <>
      <form ref={form} method="post" action="/preferences/locale" hidden>
        <input ref={choice} type="hidden" name="locale" defaultValue={locale} />
        <input type="hidden" name="returnTo" value={returnTo} />
      </form>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            data-ready={ready ? 'true' : undefined}
            className="noscript:hidden"
          >
            <Languages aria-hidden="true" />
            <span className="sr-only">{t('language')}: </span>
            <span lang={locale}>{names(locale)}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>{t('language')}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={locale} onValueChange={apply}>
            {LOCALES.map((each) => (
              <DropdownMenuRadioItem key={each} value={each} lang={each}>
                {names(each)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <noscript>
        <form method="post" action="/preferences/locale" className="flex items-center gap-2">
          <Label htmlFor={id} className="sr-only">
            {t('language')}
          </Label>
          <NativeSelect id={id} name="locale" size="sm" defaultValue={locale}>
            {LOCALES.map((each) => (
              <NativeSelectOption key={each} value={each} lang={each}>
                {names(each)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <input type="hidden" name="returnTo" value={returnTo} />
          <Button type="submit" variant="outline" size="sm">
            {t('changeLanguage')}
          </Button>
        </form>
      </noscript>
    </>
  );
}

/**
 * This page's path with its query string: where the switch comes back to. The query is written
 * again by `URLSearchParams` (`%20` becomes `+`); its values are unchanged. No Suspense boundary:
 * every page is rendered per request (the root layout reads `headers()`); a static page would need
 * one.
 */
function useReturnTo(): string {
  const pathname = usePathname();
  const query = useSearchParams().toString();
  return query === '' ? pathname : `${pathname}?${query}`;
}
