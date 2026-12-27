import { describe, expect, it } from 'vitest';
import { APPLY_REALM_LOOK_SCRIPT, readRealmLook } from '../src/infra/keycloak-realm.ts';

const look = {
  loginTheme: 'app',
  internationalizationEnabled: true,
  supportedLocales: ['en', 'de'],
  defaultLocale: 'en',
};

describe('the realm look that infra:up applies', () => {
  it('takes only the login theme and the languages from the realm file', () => {
    const realm = { realm: 'fictional', users: [{ username: 'alice' }], clients: [], ...look };
    expect(readRealmLook(realm)).toEqual(look);
  });

  it('refuses a realm file without one of the settings, or with a malformed one', () => {
    const withoutTheme: Partial<typeof look> = { ...look };
    delete withoutTheme.loginTheme;
    expect(() => readRealmLook(withoutTheme)).toThrow(/loginTheme/);
    expect(() => readRealmLook({ ...look, loginTheme: '../base' })).toThrow(/loginTheme/);
    expect(() => readRealmLook({ ...look, supportedLocales: [] })).toThrow(/supportedLocales/);
    expect(() => readRealmLook({ ...look, defaultLocale: 'fr' })).toThrow('supportedLocales');
  });

  it('signs in without the password in any argument, and removes its token file', () => {
    expect(APPLY_REALM_LOOK_SCRIPT).not.toMatch(/--password|-p\s/);
    expect(APPLY_REALM_LOOK_SCRIPT).toContain('KC_CLI_PASSWORD="$KC_BOOTSTRAP_ADMIN_PASSWORD"');
    expect(APPLY_REALM_LOOK_SCRIPT).toMatch(/trap 'rm -f "\$cfg"' EXIT/);
    expect(APPLY_REALM_LOOK_SCRIPT).toContain('update "realms/$1" --config "$cfg" -f -');
  });
});
