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
import { ChevronDown } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_LOCALE, LOCALE_FLAGS, LOCALES, type Locale } from '../../i18n/locales.ts';
import { useCurrentPath } from '../../lib/current-path.ts';

/** A picture beside the language's name or code, which say it: nothing for screen readers. */
function Flag({ locale }: { readonly locale: Locale }): ReactNode {
  return <img src={LOCALE_FLAGS[locale]} alt="" className="h-3 w-4.5 rounded-sm object-cover" />;
}

/**
 * The header's language choice (docs/adr/0044): shadcn/ui's DropdownMenu behind a button with a flag
 * and the current language's short code, and a radio group of the languages, each named in itself and
 * marked with its `lang`. The flags are pictures only (docs/adr/0051): the name says the language.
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
  const current = useLocale();
  const locale = LOCALES.find((each) => each === current) ?? DEFAULT_LOCALE;
  const returnTo = useCurrentPath();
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
            <Flag locale={locale} />
            <span className="sr-only">
              {t('language')}: <span lang={locale}>{names(locale)}</span>{' '}
            </span>
            <span className="uppercase">{locale}</span>
            <ChevronDown aria-hidden="true" className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>{t('language')}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={locale} onValueChange={apply}>
            {LOCALES.map((each) => (
              <DropdownMenuRadioItem key={each} value={each} lang={each}>
                <Flag locale={each} />
                {names(each)}
                <span
                  aria-hidden="true"
                  className="ml-auto text-xs text-muted-foreground uppercase"
                >
                  {each}
                </span>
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
