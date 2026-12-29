import { Button, Header, SkipLink } from '@workspace/ui';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { APP_HOME, SIGN_IN_HREF } from '../../lib/navigation.ts';
import { LanguageSwitcher } from './language-switcher.tsx';
import { ThemeToggle } from './theme-toggle.tsx';

export const PUBLIC_CONTENT_ID = 'content';

/** The landing page's sections the header links to, by their element ids. */
export const SECTIONS = ['features', 'pricing'] as const;

/**
 * The header of the public pages (docs/adr/0042): the product's name, links to the landing page's
 * sections, the language, light or dark mode (docs/adr/0043), and signing in. No sidebar: that is
 * the signed-in app's. A signed-in viewer on a public page (a page that does not exist) gets a link
 * into the app instead.
 */
export async function PublicHeader({
  signedIn,
}: {
  readonly signedIn: boolean;
}): Promise<ReactNode> {
  const [t, app] = await Promise.all([getTranslations('layout'), getTranslations('app')]);
  return (
    <>
      <SkipLink href={`#${PUBLIC_CONTENT_ID}`}>{t('skipToContent')}</SkipLink>
      <Header>
        <Link href="/" className="mr-auto font-semibold">
          {app('title')}
        </Link>
        <nav aria-label={t('sections')} className="flex items-center gap-1">
          {SECTIONS.map((section) => (
            <Button key={section} asChild variant="ghost" size="sm">
              <a href={`/#${section}`}>{t(`section.${section}`)}</a>
            </Button>
          ))}
        </nav>
        <div className="flex flex-wrap items-center gap-3">
          <LanguageSwitcher />
          <ThemeToggle />
          {signedIn ? (
            <Button asChild size="sm">
              <Link href={APP_HOME}>{t('openApp')}</Link>
            </Button>
          ) : (
            <Button asChild variant="outline" size="sm">
              <a href={SIGN_IN_HREF}>{t('signIn')}</a>
            </Button>
          )}
        </div>
      </Header>
    </>
  );
}
