'use client';

import {
  Button,
  Field,
  FieldDescription,
  FieldError,
  Input,
  Label,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@workspace/ui';
import { useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '../../../../../../i18n/locales.ts';
import type { NameDraft, NameProblems } from '../../../../../../lib/role-form.ts';

/** The name in one language, with a button that copies the default language's. */
function NameField({
  locale,
  names,
  problem,
  onNames,
}: {
  readonly locale: Locale;
  readonly names: NameDraft;
  /** What is wrong with it, once it was submitted. */
  readonly problem: string | undefined;
  readonly onNames: (names: NameDraft) => void;
}): ReactNode {
  const t = useTranslations('tenant.roles.form');
  const languages = useTranslations('locales');
  const id = useId();
  return (
    <Field>
      <Label htmlFor={id}>{t('nameIn', { language: languages(locale) })}</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          className="min-w-0 flex-1"
          value={names[locale]}
          lang={locale}
          required
          maxLength={63}
          autoComplete="off"
          aria-describedby={problem === undefined ? `${id}-hint` : `${id}-hint ${id}-problem`}
          aria-invalid={problem !== undefined}
          onChange={(event) => {
            onNames({ ...names, [locale]: event.target.value });
          }}
        />
        {locale !== DEFAULT_LOCALE && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={names[DEFAULT_LOCALE].trim() === ''}
            onClick={() => {
              onNames({ ...names, [locale]: names[DEFAULT_LOCALE] });
            }}
          >
            {t('sameAs', { language: languages(DEFAULT_LOCALE) })}
          </Button>
        )}
      </div>
      <FieldDescription id={`${id}-hint`}>{t('nameHint')}</FieldDescription>
      {problem !== undefined && <FieldError id={`${id}-problem`}>{problem}</FieldError>}
    </Field>
  );
}

/** The name of a role in every language, a tab for each; a tab whose name is not right is marked. */
export function RoleNames({
  names,
  onNames,
  problems,
  submitted,
  tab,
  onTab,
}: {
  readonly names: NameDraft;
  readonly onNames: (names: NameDraft) => void;
  readonly problems: NameProblems;
  /** Whether the form was submitted: only then a field says what is wrong with it. */
  readonly submitted: boolean;
  readonly tab: Locale;
  readonly onTab: (tab: Locale) => void;
}): ReactNode {
  const t = useTranslations('tenant.roles.form');
  const languages = useTranslations('locales');
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        onTab(LOCALES.find((locale) => locale === next) ?? DEFAULT_LOCALE);
      }}
    >
      <TabsList aria-label={t('names')}>
        {LOCALES.map((locale) => (
          <TabsTrigger key={locale} value={locale}>
            <span lang={locale}>{languages(locale)}</span>
            {problems[locale] !== undefined && (
              <>
                <span aria-hidden="true" className="size-2 rounded-full bg-destructive" />
                <span className="sr-only">
                  {t(problems[locale] === 'missing' ? 'incomplete' : 'refused')}
                </span>
              </>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
      {LOCALES.map((locale) => {
        const problem = problems[locale];
        return (
          <TabsContent key={locale} value={locale}>
            <NameField
              locale={locale}
              names={names}
              onNames={onNames}
              problem={submitted && problem !== undefined ? t(`problems.${problem}`) : undefined}
            />
          </TabsContent>
        );
      })}
    </Tabs>
  );
}
