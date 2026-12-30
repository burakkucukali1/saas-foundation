import { Alert, Button } from '@workspace/ui';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { SIGN_IN_HREF } from '../../lib/navigation.ts';
import { headerProfile } from '../../server/account-data.ts';
import { currentUser, sidebarPreference } from '../../server/session.ts';
import { myTenants, reportFailure } from '../../server/tenant-data.ts';
import { AppShell } from '../_shell/app-shell.tsx';
import { AppSidebar } from '../_shell/app-sidebar.tsx';
import { LanguageSwitcher } from '../_shell/language-switcher.tsx';
import { PageTitle } from '../_shell/page-title.tsx';
import { SettingsBackLink } from '../_shell/settings-back-link.tsx';
import { ThemeToggle } from '../_shell/theme-toggle.tsx';
import { UserMenu } from '../_shell/user-menu.tsx';

// The frame of the signed-in app area (docs/adr/0025, 0042, 0051): the sidebar with the workspace and
// the pages, a header with the page's title, the language, light or dark mode (docs/adr/0043) and
// the user, and the page itself. Signed out, only /invitations/accept with a missing token, and an
// error, can render here; then the header offers signing in. Signing in and out stay the
// backend-for-frontend's OIDC flow (docs/adr/0009): a link to /auth/login and a form to
// /auth/logout; no token reaches the browser.
export default async function AppLayout({
  children,
}: {
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const [t, user, sidebar] = await Promise.all([
    getTranslations('layout'),
    currentUser(),
    sidebarPreference(),
  ]);
  // Without an answer the sidebar shows the app's pages only, and the menu the username; the page
  // says the rest.
  const [tenants, profile] =
    user === undefined
      ? [[], undefined]
      : await Promise.all([
          myTenants().catch(async (error: unknown) => {
            await reportFailure('navigation tenants failed', error);
            return [];
          }),
          headerProfile(),
        ]);
  return (
    <AppShell
      sidebarCookieName={sidebar.cookieName}
      initiallyCollapsed={sidebar.collapsed}
      labels={{
        skipToContent: t('skipToContent'),
        menu: t('menu'),
        sidebar: t('sidebar'),
        closeMenu: t('closeMenu'),
      }}
      title={
        <>
          <SettingsBackLink />
          <PageTitle />
        </>
      }
      actions={
        <div className="flex shrink-0 items-center gap-1 noscript:shrink noscript:flex-wrap">
          <LanguageSwitcher />
          <ThemeToggle />
          {user === undefined ? (
            <Button asChild variant="outline" size="sm">
              <a href={SIGN_IN_HREF}>{t('signIn')}</a>
            </Button>
          ) : (
            <UserMenu
              user={{
                username: user.username,
                ...(profile === undefined ? {} : { name: profile.name }),
                ...(profile?.email === undefined ? {} : { email: profile.email }),
              }}
            />
          )}
        </div>
      }
      sidebar={
        <AppSidebar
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
