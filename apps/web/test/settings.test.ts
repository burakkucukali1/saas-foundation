import { describe, expect, it } from 'vitest';
import {
  settingsBackHref,
  settingsHref,
  settingsSectionOf,
  settingsSections,
} from '../src/lib/settings.ts';

// The settings area's addresses (docs/adr/0050, 0058).

describe('the settings addresses', () => {
  it.each([{}, { tenantSlug: 'north' }])('lead to a page that knows its section (%o)', (scope) => {
    for (const section of settingsSections(scope)) {
      expect(settingsSectionOf(settingsHref(scope, section))).toBe(section);
      expect(settingsSectionOf(`${settingsHref(scope, section)}/`)).toBe(section);
    }
  });

  it("have the members, roles and activity in a tenant's settings, not in the account's", () => {
    expect(settingsSections({ tenantSlug: 'north' })).toEqual([
      'general',
      'members',
      'roles',
      'activity',
      'profile',
      'security',
      'danger-zone',
    ]);
    expect(settingsSections({})).toEqual(['general', 'profile', 'security', 'danger-zone']);
    expect(settingsSectionOf('/account/members')).toBeUndefined();
  });

  it("keep the account's page where it was, and encode the tenant's slug", () => {
    expect(settingsHref({}, 'profile')).toBe('/account');
    expect(settingsHref({ tenantSlug: 'a b' }, 'security')).toBe('/t/a%20b/settings/security');
  });

  it('are no other page', () => {
    for (const path of ['/', '/app', '/accounts', '/account/other', '/t/north', '/t/account']) {
      expect(settingsSectionOf(path), path).toBeUndefined();
      expect(settingsBackHref(path, '/app'), path).toBeUndefined();
    }
  });

  it("lead back to the tenant's page, or to the app's home", () => {
    expect(settingsBackHref('/t/north/settings/profile', '/app')).toBe('/t/north');
    expect(settingsBackHref('/t/a%20b/settings/profile', '/app')).toBe('/t/a%20b');
    expect(settingsBackHref('/account/security', '/app')).toBe('/app');
  });
});
