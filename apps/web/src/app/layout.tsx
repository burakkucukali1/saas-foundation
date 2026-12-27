import './globals.css';
import { Button } from '@workspace/ui';
import { QueryProvider } from '@workspace/web-core/query-provider';
import type { Metadata } from 'next';
import Link from 'next/link';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { currentUser, sidebarPreference } from '../server/session.ts';
import { myTenants, reportFailure } from '../server/tenant-data.ts';
import { AppNav } from './_shell/app-nav.tsx';
import { BrowserErrorReporting } from './_shell/browser-error-reporting.tsx';
import { browserErrorReportingConfig } from './_shell/error-reporting-config.ts';
import { AppShell } from './_shell/app-shell.tsx';
import { LanguageSwitcher } from './_shell/language-switcher.tsx';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('app');
  return { title: t('title') };
}

// The frame of every page (docs/adr/0025): header with the language and signing in or out, the
// sidebar with the app's and the tenant's pages, and the page itself. Signing in and out stay the
// backend-for-frontend's OIDC flow (docs/adr/0009): a link to /auth/login and a form to
// /auth/logout; no token reaches the browser.
export default async function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const [locale, t, app, user, sidebar] = await Promise.all([
    getLocale(),
    getTranslations('layout'),
    getTranslations('app'),
    currentUser(),
    sidebarPreference(),
  ]);
  // Without an answer from tenancy the sidebar shows the app's pages only; the page says the rest.
  const tenants =
    user === undefined
      ? []
      : await myTenants().catch(async (error: unknown) => {
          await reportFailure('navigation tenants failed', error);
          return [];
        });
  const errorReporting = browserErrorReportingConfig();
  return (
    <html lang={locale}>
      <body className="min-h-screen bg-background font-sans text-base text-foreground">
        {errorReporting === undefined ? null : <BrowserErrorReporting config={errorReporting} />}
        <NextIntlClientProvider>
          <QueryProvider>
            <AppShell
              sidebarCookieName={sidebar.cookieName}
              initiallyCollapsed={sidebar.collapsed}
              labels={{
                skipToContent: t('skipToContent'),
                menu: t('menu'),
                navigation: t('navigation'),
              }}
              title={<Link href="/">{app('title')}</Link>}
              actions={
                <div className="flex flex-wrap items-center gap-3">
                  <LanguageSwitcher />
                  {user === undefined ? (
                    <a
                      className="text-sm font-medium text-primary underline underline-offset-4"
                      href="/auth/login?returnTo=/"
                    >
                      {t('signIn')}
                    </a>
                  ) : (
                    <form method="post" action="/auth/logout" className="flex items-center gap-2">
                      <span className="text-sm text-muted-foreground" data-testid="header-user">
                        {t('signedInAs', { username: user.username })}
                      </span>
                      <Button type="submit" variant="secondary" size="sm">
                        {t('signOut')}
                      </Button>
                    </form>
                  )}
                </div>
              }
              navigation={
                <AppNav
                  tenants={tenants.map(({ slug, name }) => ({ slug, name }))}
                  signedIn={user !== undefined}
                />
              }
            >
              {children}
            </AppShell>
          </QueryProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
