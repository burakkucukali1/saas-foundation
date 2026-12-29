import { describe, expect, it } from 'vitest';
import { navigationOf } from '../src/lib/navigation.ts';

// The sidebar's links (docs/adr/0025): pages that exist, and the one shown now marked.

const tenants = [
  { slug: 'north', name: 'North' },
  { slug: 'south', name: 'South' },
];

describe('the navigation', () => {
  it("offers the app's home only to a viewer who is not signed in", () => {
    expect(navigationOf('/app', [], false)).toEqual({
      app: [{ key: 'home', href: '/app', current: true }],
    });
  });

  it('offers the account to a signed-in viewer and marks the page shown', () => {
    const { app } = navigationOf('/account', [], true);
    expect(app).toEqual([
      { key: 'home', href: '/app', current: false },
      { key: 'account', href: '/account', current: true },
    ]);
  });

  it("leads home to the app's home, not to the public landing page (docs/adr/0042)", () => {
    expect(navigationOf('/', [], true).app[0]).toEqual({
      key: 'home',
      href: '/app',
      current: false,
    });
  });

  it("links to the shown tenant's page, roles and members", () => {
    expect(navigationOf('/t/south', tenants, true).tenant).toEqual({
      name: 'South',
      items: [
        { key: 'overview', href: '/t/south', current: true },
        { key: 'roles', href: '/t/south#roles', current: false },
        { key: 'members', href: '/t/south#members', current: false },
      ],
    });
  });

  it('falls back to the first tenant elsewhere, and on a tenant the viewer does not have', () => {
    for (const path of ['/', '/account', '/t/west', '/t/north/other']) {
      const { tenant } = navigationOf(path, tenants, true);
      expect(tenant?.name).toBe('North');
      expect(tenant?.items.some((item) => item.current)).toBe(false);
    }
  });

  it('marks the tenant page current with a trailing slash too, and encodes the slug in its links', () => {
    const { tenant } = navigationOf('/t/south/', tenants, true);
    expect(tenant?.items[0]).toEqual({ key: 'overview', href: '/t/south', current: true });
    const odd = navigationOf('/', [{ slug: 'a b', name: 'Odd' }], true).tenant;
    expect(odd?.items.map((item) => item.href)).toEqual([
      '/t/a%20b',
      '/t/a%20b#roles',
      '/t/a%20b#members',
    ]);
  });

  it('shows no tenant links without tenants', () => {
    expect(navigationOf('/t/north', [], true).tenant).toBeUndefined();
  });
});
