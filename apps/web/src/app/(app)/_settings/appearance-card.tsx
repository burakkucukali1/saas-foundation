import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Label,
  NativeSelect,
  NativeSelectOption,
} from '@workspace/ui';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { LOCALES } from '../../../i18n/locales.ts';
import { ThemeSelect } from './theme-select.tsx';

const LANGUAGE_ID = 'settings-language';

/**
 * The language and the mode of this browser, as in the header. The language is a plain form
 * (docs/adr/0025), so it works without JavaScript too.
 */
export async function AppearanceCard({
  returnTo,
}: {
  /** The page the language form comes back to. */
  readonly returnTo: string;
}): Promise<ReactNode> {
  const [t, layout, names, locale] = await Promise.all([
    getTranslations('settings.appearance'),
    getTranslations('layout'),
    getTranslations('locales'),
    getLocale(),
  ]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form method="post" action="/preferences/locale">
          <Field>
            <Label htmlFor={LANGUAGE_ID}>{layout('language')}</Label>
            <div className="flex items-center gap-2 [&>[data-slot=native-select-wrapper]]:flex-1">
              <NativeSelect id={LANGUAGE_ID} name="locale" defaultValue={locale}>
                {LOCALES.map((each) => (
                  <NativeSelectOption key={each} value={each} lang={each}>
                    {names(each)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <input type="hidden" name="returnTo" value={returnTo} />
              <Button type="submit" variant="outline">
                {layout('changeLanguage')}
              </Button>
            </div>
          </Field>
        </form>
        <ThemeSelect />
      </CardContent>
    </Card>
  );
}
