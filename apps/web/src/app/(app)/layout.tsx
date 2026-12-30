import { Alert, Button } from '@workspace/ui';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { currentUser, sidebarPreference } from '../../server/session.ts';
import { myTenants, reportFailure } from '../../server/tenant-data.ts';
import { AppNav } from '../_shell/app-nav.tsx';
import { AppShell } from '../_shell/app-shell.tsx';
import { LanguageSwitcher } from '../_shell/language-switcher.tsx';
import { SettingsBackLink } from '../_shell/settings-back-link.tsx';
import { ThemeToggle } from '../_shell/theme-toggle.tsx';
import { APP_HOME, SIGN_IN_HREF } from '../../lib/navigation.ts';

// The frame of the signed-in app area (docs/adr/0025, 0042): header with the language, light or dark
// mode (docs/adr/0043) and signing out, the sidebar with the app's and the tenant's pages, and the
// page itself. Signed out, only /invitations/accept with a missing token, and an error, can render
// here; then the header offers signing in. Signing in and out stay the backend-for-frontend's OIDC
// flow (docs/adr/0009): a link to /auth/login and a form to /auth/logout; no token reaches the
// browser.
export default async function AppLayout({
  children,
}: {
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const [t, app, user, sidebar] = await Promise.all([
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
  return (
    <AppShell
      sidebarCookieName={sidebar.cookieName}
      initiallyCollapsed={sidebar.collapsed}
      labels={{
        skipToContent: t('skipToContent'),
        menu: t('menu'),
        navigation: t('navigation'),
      }}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <SettingsBackLink />
          <Link href={APP_HOME}>{app('title')}</Link>
        </span>
      }
      actions={
        <div className="flex flex-wrap items-center gap-3">
          <LanguageSwitcher />
          <ThemeToggle />
          {user === undefined ? (
            <Button asChild variant="outline" size="sm">
              <a href={SIGN_IN_HREF}>{t('signIn')}</a>
            </Button>
          ) : (
            <form method="post" action="/auth/logout" className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground" data-testid="header-user">
                {t('signedInAs', { username: user.username })}
              </span>
              <Button type="submit" variant="outline" size="sm">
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
      {/* The app area's own forms call the backend-for-frontend's API from the browser
          (docs/adr/0046): without JavaScript a viewer can read and move around, and is told so. */}
      <noscript>
        <Alert>{t('noScript')}</Alert>
      </noscript>
      {children}
    </AppShell>
  );
}
