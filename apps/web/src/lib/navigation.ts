// The sidebar's links (docs/adr/0025), as plain data so that they can be tested without a browser.
// They link to pages that exist: the app's home, the account, a tenant's page with its roles and
// members panels (anchors on that page), and the tenant's settings (docs/adr/0050).

import { settingsHref } from './settings.ts';

/**
 * The signed-in app's home (docs/adr/0042): the viewer's tenants, or the form to make one. "/" is
 * the public landing page, and sends a signed-in viewer here.
 */
export const APP_HOME = '/app';

/** Where the sign-in buttons lead: Keycloak, then back to the app's home. */
export const SIGN_IN_HREF = `/auth/login?returnTo=${APP_HOME}`;

/**
 * The pages the proxy sends to the login without a session cookie: the app's home, the account and
 * the tenants' pages. An optimistic check only: each page checks the session itself. A test holds
 * it to APP_HOME.
 */
export const PROTECTED_PATHS = /^\/(?:app|account|t)(?:\/|$)/;

export interface NavTenant {
  readonly slug: string;
  readonly name: string;
}

export type AppItem = 'home' | 'account';
export type TenantItem = 'overview' | 'roles' | 'members' | 'settings';

export interface NavItem<K extends string> {
  readonly key: K;
  readonly href: string;
  /** The page shown now; a panel's anchor is never "current", its page is. */
  readonly current: boolean;
}

export interface Navigation {
  readonly app: readonly NavItem<AppItem>[];
  /** The tenant of the page shown now, else the viewer's first; none without tenants. */
  readonly tenant?: { readonly name: string; readonly items: readonly NavItem<TenantItem>[] };
}

/** A tenant's page, and those below it (its settings). */
const TENANT_PATH = /^\/t\/([^/]+)(?:\/(.*))?$/;

const SETTINGS_BELOW = /^settings(?:\/|$)/;
const ACCOUNT_PATH = /^\/account(?:\/|$)/;

export function navigationOf(
  pathname: string,
  tenants: readonly NavTenant[],
  signedIn: boolean,
): Navigation {
  const app: NavItem<AppItem>[] = [{ key: 'home', href: APP_HOME, current: pathname === APP_HOME }];
  if (signedIn)
    app.push({ key: 'account', href: '/account', current: ACCOUNT_PATH.test(pathname) });
  const [, shown, below = ''] = TENANT_PATH.exec(pathname) ?? [];
  const tenant = tenants.find((each) => each.slug === shown) ?? tenants[0];
  if (tenant === undefined) return { app };
  const page = `/t/${encodeURIComponent(tenant.slug)}`;
  const onTenant = shown === tenant.slug;
  return {
    app,
    tenant: {
      name: tenant.name,
      items: [
        { key: 'overview', href: page, current: onTenant && below === '' },
        { key: 'roles', href: `${page}#roles`, current: false },
        { key: 'members', href: `${page}#members`, current: false },
        {
          key: 'settings',
          href: settingsHref({ tenantSlug: tenant.slug }, 'general'),
          current: onTenant && SETTINGS_BELOW.test(below),
        },
      ],
    },
  };
}
