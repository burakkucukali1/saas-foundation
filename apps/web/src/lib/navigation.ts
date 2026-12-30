// The sidebar's links (docs/adr/0025, 0051), as plain data so that they can be tested without a
// browser. They link to pages that exist: the app's home, a tenant's pages, its members and roles
// panels (anchors on its overview), and the settings (docs/adr/0050).

import { settingsHref, settingsSectionOf } from './settings.ts';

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

/** A tenant's overview; its other pages are below it. */
export function tenantHref(slug: string): string {
  return `/t/${encodeURIComponent(slug)}`;
}

export function projectsHref(slug: string): string {
  return `${tenantHref(slug)}/projects`;
}

export function billingHref(slug: string): string {
  return `${tenantHref(slug)}/billing`;
}

export interface NavTenant {
  readonly slug: string;
  readonly name: string;
}

export type NavGroupKey = 'general' | 'workspace' | 'team' | 'manage';
export type NavItemKey =
  'home' | 'overview' | 'projects' | 'members' | 'roles' | 'billing' | 'settings';

export interface NavItem {
  readonly key: NavItemKey;
  readonly href: string;
  /** The page shown now; a panel's anchor is never "current", its page is. */
  readonly current: boolean;
}

export interface NavGroup {
  readonly key: NavGroupKey;
  readonly items: readonly NavItem[];
}

export interface Navigation {
  /** The tenant of the page shown now, else the viewer's first; none without tenants. */
  readonly tenant?: NavTenant;
  readonly groups: readonly NavGroup[];
}

/** A tenant's page, and the first part of the path below it. */
const TENANT_PATH = /^\/t\/([^/]+)(?:\/([^/]*))?/;

/** What a path shows, as the header and the sidebar name it. */
export type Page = Exclude<NavItemKey, 'members' | 'roles'> | 'invitation';

const TENANT_PAGES: ReadonlyMap<string, Page> = new Map([
  ['', 'overview'],
  ['projects', 'projects'],
  ['billing', 'billing'],
  ['settings', 'settings'],
]);

export function pageOf(pathname: string): Page | undefined {
  if (pathname === APP_HOME) return 'home';
  if (pathname === '/invitations/accept') return 'invitation';
  if (settingsSectionOf(pathname) !== undefined) return 'settings';
  const below = TENANT_PATH.exec(pathname);
  return below === null ? undefined : TENANT_PAGES.get(below[2] ?? '');
}

export function navigationOf(
  pathname: string,
  tenants: readonly NavTenant[],
  signedIn: boolean,
): Navigation {
  const page = pageOf(pathname);
  const shown = TENANT_PATH.exec(pathname)?.[1];
  const home: NavItem = { key: 'home', href: APP_HOME, current: page === 'home' };
  const tenant =
    tenants.find((each) => tenantHref(each.slug) === `/t/${shown ?? ''}`) ?? tenants[0];
  if (tenant === undefined) {
    const account: NavItem = {
      key: 'settings',
      href: settingsHref({}, 'general'),
      current: page === 'settings',
    };
    return { groups: [{ key: 'general', items: signedIn ? [home, account] : [home] }] };
  }
  const { slug } = tenant;
  // The account's settings belong to no tenant; another tenant's page is none of this one's.
  const here = shown === undefined || tenantHref(slug) === `/t/${shown}`;
  const link = (key: NavItemKey, href: string): NavItem => ({
    key,
    href,
    current: here && key === page,
  });
  return {
    tenant,
    groups: [
      { key: 'general', items: [home] },
      {
        key: 'workspace',
        items: [link('overview', tenantHref(slug)), link('projects', projectsHref(slug))],
      },
      {
        key: 'team',
        items: [
          link('members', `${tenantHref(slug)}#members`),
          link('roles', `${tenantHref(slug)}#roles`),
        ],
      },
      {
        key: 'manage',
        items: [
          link('billing', billingHref(slug)),
          link('settings', settingsHref({ tenantSlug: slug }, 'general')),
        ],
      },
    ],
  };
}
