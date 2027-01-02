import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPLY_REALM_LOOK_SCRIPT,
  APPLY_SERVICE_CLIENT_SCRIPT,
  APPLY_USER_ROLE_SCRIPT,
  readRealmLook,
  readServiceClients,
  readUserProfile,
  readUserRoles,
  serviceClientInput,
} from '../src/infra/keycloak-realm.ts';

const look = {
  loginTheme: 'app',
  emailTheme: 'app',
  internationalizationEnabled: true,
  supportedLocales: ['en', 'de'],
  defaultLocale: 'en',
};

describe('the realm look that infra:up applies', () => {
  it('takes only the themes and the languages from the realm file', () => {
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

describe('pnpm infra:up', () => {
  it('applies the realm look after the containers are up, and fails when it fails', () => {
    const cli = readFileSync(
      path.join(import.meta.dirname, '..', 'src', 'infra', 'infra-cli.ts'),
      'utf8',
    );
    const up = cli.slice(cli.indexOf("case 'up':"), cli.indexOf("case 'check':"));
    const started = up.indexOf("compose(context, ['up'");
    const applied = up.indexOf('if (applyRealmLook(context) !== 0) {');
    expect(started).toBeGreaterThan(-1);
    expect(applied).toBeGreaterThan(started);
    expect(up.slice(applied)).toMatch(/^[^}]*process\.exit\(1\)/);
  });

  it('applies the mail server with the provider of .env, and fails when it fails', () => {
    const cli = readFileSync(
      path.join(import.meta.dirname, '..', 'src', 'infra', 'infra-cli.ts'),
      'utf8',
    );
    const up = cli.slice(cli.indexOf("case 'up':"), cli.indexOf("case 'check':"));
    const email = up.indexOf('if (applyRealmEmail(context, dotenv) !== 0) {');
    expect(email).toBeGreaterThan(up.indexOf("compose(context, ['up'"));
    expect(up.slice(email)).toMatch(/^[^}]*process\.exit\(1\)/);
  });

  it("applies the services' clients after the look, and fails when it fails", () => {
    const cli = readFileSync(
      path.join(import.meta.dirname, '..', 'src', 'infra', 'infra-cli.ts'),
      'utf8',
    );
    const up = cli.slice(cli.indexOf("case 'up':"), cli.indexOf("case 'check':"));
    const look = up.indexOf('if (applyRealmLook(context) !== 0) {');
    const clients = up.indexOf('if (applyServiceClients(context, dotenv) !== 0) {');
    expect(clients).toBeGreaterThan(look);
    expect(up.slice(clients)).toMatch(/^[^}]*process\.exit\(1\)/);
  });
});

describe('what the account settings need of the realm (docs/adr/0050)', () => {
  const realm = JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, '../../../infra/keycloak/realms/saas-foundation-realm.json'),
      'utf8',
    ),
  ) as Record<string, unknown>;

  it('is applied by infra:up after the clients, whose accounts get roles, and fails when it fails', () => {
    const cli = readFileSync(
      path.join(import.meta.dirname, '..', 'src', 'infra', 'infra-cli.ts'),
      'utf8',
    );
    const up = cli.slice(cli.indexOf("case 'up':"), cli.indexOf("case 'check':"));
    const accounts = up.indexOf('if (applyRealmAccounts(context) !== 0) {');
    expect(accounts).toBeGreaterThan(up.indexOf('applyServiceClients(context, dotenv)'));
    expect(up.slice(accounts)).toMatch(/^[^}]*process\.exit\(1\)/);
  });

  it('lets users change their names, not their email address, and needs no last name', () => {
    const { attributes } = readUserProfile(realm) as {
      attributes: { name: string; permissions: { edit: string[] }; required?: unknown }[];
    };
    const of = (name: string) => attributes.find((attribute) => attribute.name === name);
    expect(of('email')?.permissions.edit).toEqual(['admin']);
    expect(of('username')?.permissions.edit).toEqual(['admin']);
    for (const name of ['firstName', 'lastName']) {
      expect(of(name)?.permissions.edit).toEqual(['admin', 'user']);
    }
    expect(of('lastName')?.required).toBeUndefined();
  });

  it.each(['email', 'username'])(
    'refuses a profile with which users could change their %s',
    (own) => {
      const profile = {
        attributes: ['email', 'username'].map((name) => ({
          name,
          permissions: { view: ['user'], edit: name === own ? ['admin', 'user'] : ['admin'] },
        })),
      };
      const components = {
        'org.keycloak.userprofile.UserProfileProvider': [
          { config: { 'kc.user.profile.config': [JSON.stringify(profile)] } },
        ],
      };
      expect(() => readUserProfile({ components })).toThrow(`change the ${own}.`);
    },
  );

  it('gives the local users their own account, and each service account only what it needs of the users', () => {
    const roles = readUserRoles(realm).map((each) => Object.values(each).join(' '));
    expect(roles).toEqual([
      'alice account manage-account',
      'alice account view-profile',
      'bob account manage-account',
      'bob account view-profile',
      'service-account-notification-service realm-management manage-users',
      'service-account-notification-service realm-management view-events',
      'service-account-directory-service realm-management view-users',
    ]);
    // Names go into a command line, so they are plain words.
    const odd = { users: [{ username: 'alice; true', clientRoles: {} }] };
    expect(() => readUserRoles(odd)).toThrow();
    expect(APPLY_USER_ROLE_SCRIPT).toContain('--uusername "$2" --cclientid "$3" --rolename "$4"');
  });
});

const tenancyClient = {
  clientId: 'tenancy-service',
  enabled: true,
  publicClient: false,
  serviceAccountsEnabled: true,
  standardFlowEnabled: false,
  implicitFlowEnabled: false,
  directAccessGrantsEnabled: false,
  attributes: {
    'oauth2.device.authorization.grant.enabled': 'false',
    'oidc.ciba.grant.enabled': 'false',
  },
  secret: '${TENANCY_CLIENT_SECRET}',
};

describe("the services' own clients that infra:up applies (docs/adr/0034)", () => {
  it("are the realm file's clients with a service account, with the .env key of their secret", () => {
    const realm = JSON.parse(
      readFileSync(
        path.join(
          import.meta.dirname,
          '..',
          '..',
          '..',
          'infra',
          'keycloak',
          'realms',
          'saas-foundation-realm.json',
        ),
        'utf8',
      ),
    ) as unknown;
    const clients = readServiceClients(realm);
    expect(clients.map((client) => [client.clientId, client.secretKey])).toEqual([
      ['tenancy-service', 'TENANCY_CLIENT_SECRET'],
      ['operator-service', 'OPERATOR_CLIENT_SECRET'],
      ['notification-service', 'NOTIFICATION_CLIENT_SECRET'],
      ['notifier-service', 'NOTIFIER_CLIENT_SECRET'],
      ['directory-service', 'DIRECTORY_CLIENT_SECRET'],
    ]);
    // Keycloak stores a client's name and description in 255 characters; a longer one fails the
    // creation of the client in a running realm, with an unknown error only.
    for (const client of clients) {
      for (const field of ['name', 'description']) {
        const value = client.representation[field];
        expect(typeof value === 'string' ? value.length : 0).toBeLessThanOrEqual(255);
      }
    }
  });

  it('refuses a service client that allows a user to sign in, or holds a literal secret', () => {
    for (const change of [
      { standardFlowEnabled: true },
      { directAccessGrantsEnabled: true },
      { implicitFlowEnabled: true },
      { publicClient: true },
      { attributes: {} },
      {
        attributes: {
          ...tenancyClient.attributes,
          'oauth2.device.authorization.grant.enabled': 'true',
        },
      },
      { attributes: { ...tenancyClient.attributes, 'oidc.ciba.grant.enabled': 'true' } },
      { attributes: { ...tenancyClient.attributes, 'standard.token.exchange.enabled': 'true' } },
      { secret: 'fictional-literal-secret' },
      { clientId: 'tenancy' },
    ]) {
      expect(() => readServiceClients({ clients: [{ ...tenancyClient, ...change }] })).toThrow();
    }
    // A client without a service account is not one of them.
    expect(
      readServiceClients({ clients: [{ clientId: 'web', serviceAccountsEnabled: false }] }),
    ).toEqual([]);
  });

  it('puts the secret from .env into the input on stdin only, and names a missing key', () => {
    const [client] = readServiceClients({ clients: [tenancyClient] });
    if (client === undefined) throw new Error('one client');
    const input = serviceClientInput(client, { TENANCY_CLIENT_SECRET: 'fictional-secret-value' });
    expect(JSON.parse(input)).toMatchObject({
      clientId: 'tenancy-service',
      secret: 'fictional-secret-value',
    });
    expect(() => serviceClientInput(client, {})).toThrow(
      '.env lacks TENANCY_CLIENT_SECRET. Run `pnpm env:init` first.',
    );
    // The script takes the client id as $2 and the representation from stdin, never the secret.
    expect(APPLY_SERVICE_CLIENT_SCRIPT).toContain('-q clientId="$2"');
    expect(APPLY_SERVICE_CLIENT_SCRIPT).toContain('create clients -r "$1" --config "$cfg" -f -');
    expect(APPLY_SERVICE_CLIENT_SCRIPT).toContain(
      'update "clients/$id" -r "$1" --config "$cfg" -f -',
    );
    expect(APPLY_SERVICE_CLIENT_SCRIPT).not.toContain('secret');
  });
});
