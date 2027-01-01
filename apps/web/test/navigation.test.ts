import { describe, expect, it } from 'vitest';
import {
  APP_HOME,
  navigationOf,
  pageOf,
  PROTECTED_PATHS,
  SIGN_IN_HREF,
  type Navigation,
  type NavItem,
} from '../src/lib/navigation.ts';

describe("the app's home", () => {
  it('is protected by the proxy, with the account and the tenant pages', () => {
    for (const path of [APP_HOME, `${APP_HOME}/x`, '/account', '/t/north', '/t/north/']) {
      expect(PROTECTED_PATHS.test(path), path).toBe(true);
    }
  });

  it('leaves the public pages and look-alike paths alone', () => {
    for (const path of ['/', '/apple', '/application', '/accounts', '/team', '/no-such-page']) {
      expect(PROTECTED_PATHS.test(path), path).toBe(false);
    }
  });

  it('is where signing in returns to', () => {
    expect(SIGN_IN_HREF).toBe(`/auth/login?returnTo=${APP_HOME}`);
  });
});

// The sidebar's links (docs/adr/0025, 0051): pages that exist, in groups, and the one shown now marked.

const tenants = [
  { slug: 'north', name: 'North' },
  { slug: 'south', name: 'South' },
];

const items = (navigation: Navigation): readonly NavItem[] =>
  navigation.groups.flatMap((group) => group.items);
const current = (navigation: Navigation): readonly string[] =>
  items(navigation)
    .filter((item) => item.current)
    .map((item) => item.key);

describe('the navigation', () => {
  it("offers the app's home only to a viewer who is not signed in", () => {
    expect(navigationOf('/app', [], false)).toEqual({
      groups: [{ key: 'general', items: [{ key: 'home', href: '/app', current: true }] }],
    });
  });

  it('offers the account settings to a signed-in viewer without a tenant', () => {
    expect(navigationOf('/account', [], true)).toEqual({
      groups: [
        {
          key: 'general',
          items: [
            { key: 'home', href: '/app', current: false },
            { key: 'settings', href: '/account/general', current: true },
          ],
        },
      ],
    });
  });

  it("links to the shown tenant's pages, in groups", () => {
    const navigation = navigationOf('/t/south', tenants, true);
    expect(navigation.tenant).toEqual({ slug: 'south', name: 'South' });
    expect(
      navigation.groups.map((group) => [group.key, group.items.map((item) => item.href)]),
    ).toEqual([
      ['general', ['/app']],
      [
        'workspace',
        [
          '/t/south',
          '/t/south/projects',
          '/t/south/members',
          '/t/south/roles',
          '/t/south/activity',
        ],
      ],
      ['manage', ['/t/south/billing', '/t/south/settings/general']],
    ]);
  });

  it.each([
    ['/app', 'home'],
    ['/t/south', 'overview'],
    ['/t/south/', 'overview'],
    ['/t/south/projects', 'projects'],
    ['/t/south/projects/one', 'projects'],
    ['/t/south/billing', 'billing'],
    ['/t/south/settings', 'settings'],
    ['/t/south/settings/danger-zone', 'settings'],
    ['/t/south/activity', 'activity'],
    ['/t/south/members', 'members'],
    ['/t/south/roles', 'roles'],
    ['/account', 'settings'],
    ['/account/security', 'settings'],
  ])('marks one item on %s: %s', (pathname, key) => {
    expect(current(navigationOf(pathname, tenants, true))).toEqual([key]);
    expect(pageOf(pathname)).toBe(key);
  });

  it('says which link needs a permission: the activity, as the page shows nothing without it', () => {
    const needs = items(navigationOf('/t/north', tenants, true))
      .filter((item) => item.needs !== undefined)
      .map((item) => [item.key, item.needs]);
    expect(needs).toEqual([['activity', 'audit.records.read']]);
  });

  it('marks none on a page it does not know, and names none', () => {
    for (const pathname of ['/', '/t/south/settingsx', '/t/south/constructor', '/apple']) {
      expect(current(navigationOf(pathname, tenants, true)), pathname).toEqual([]);
      expect(pageOf(pathname), pathname).toBeUndefined();
    }
  });

  it('shows the first tenant on a page of no tenant', () => {
    for (const pathname of ['/app', '/account']) {
      expect(navigationOf(pathname, tenants, true).tenant?.slug, pathname).toBe('north');
    }
  });

  it("shows no other tenant in the place of one that is not the viewer's", () => {
    for (const pathname of ['/t/west', '/t/west/projects', '/t/west/settings/general']) {
      const navigation = navigationOf(pathname, tenants, true);
      expect(navigation.tenant, pathname).toBeUndefined();
      expect(items(navigation).map((item) => item.href)).toEqual(['/app', '/account/general']);
    }
  });

  it('leads only to pages the header has a title for', () => {
    for (const item of items(navigationOf('/t/north', tenants, true))) {
      expect(pageOf(item.href), item.key).toBe(item.key);
    }
  });

  it('encodes the slug in its links', () => {
    const odd = navigationOf('/t/a%20b/billing', [{ slug: 'a b', name: 'Odd' }], true);
    expect(current(odd)).toEqual(['billing']);
    expect(items(odd).map((item) => item.href)).toContain('/t/a%20b/billing');
  });

  it('shows no tenant without tenants', () => {
    expect(navigationOf('/t/north', [], true).tenant).toBeUndefined();
  });
});
