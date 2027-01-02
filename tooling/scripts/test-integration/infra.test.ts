// Integration tests against the running local infrastructure: `pnpm env:init && pnpm infra:up`, then
// `pnpm infra:test`. Credentials come from .env and are never printed.
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  compose,
  composeContext,
  parseComposePs,
  PROVISION_SCRIPT,
  type ComposeContext,
} from '../src/infra/compose.ts';
import { readEnvFile } from '../src/infra/env-file.ts';
import {
  APPLY_REALM_LOOK_SCRIPT,
  APPLY_USER_ROLE_SCRIPT,
  applyRealmAccounts,
  applyRealmEmail,
  applyRealmLook,
  kcadmScript,
  readRealmLookFile,
  runKcadm,
} from '../src/infra/keycloak-realm.ts';
import {
  APPLY_BROWSER_STEP_SCRIPT,
  APPLY_TOTP_ACTION_SCRIPT,
  applyTwoFactor,
  READ_BROWSER_FLOW_SCRIPT,
  RECOVERY_CODE_STEP,
} from '../src/infra/keycloak-two-factor.ts';

/**
 * The provisioned services: the scripts' own list, and those compose adds through EXTRA_SERVICES (the
 * sample's block, docs/adr/0017), so the checks cover them as well.
 */
const SERVICES: readonly string[] = [
  'tenancy',
  'access',
  'entitlement',
  'audit',
  'notification',
  'billing',
  ...(/^\s+EXTRA_SERVICES: (.+)$/m
    .exec(readFileSync(path.join(import.meta.dirname, '../../../infra/compose.yaml'), 'utf8'))?.[1]
    ?.trim()
    .split(/\s+/) ?? []),
];

let context: ComposeContext;
let env: Readonly<Record<string, string>>;

function secret(name: string): string {
  const value = env[name];
  if (value === undefined || value === '') throw new Error(`${name} missing from .env`);
  return value;
}

function basicAuth(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
}

/**
 * Runs SQL inside the postgres container as `user` (over TCP, so password authentication applies).
 * The password travels in the environment of the docker process, never on its command line.
 */
function psql(user: string, password: string, database: string, sql: string) {
  return compose(
    context,
    [
      'exec',
      '-T',
      '-e',
      'PGPASSWORD',
      'postgres',
      'psql',
      '-h',
      '127.0.0.1',
      '-U',
      user,
      '-d',
      database,
      '-v',
      'ON_ERROR_STOP=1',
      '-qAt',
      '-c',
      sql,
    ],
    { capture: true, env: { PGPASSWORD: password } },
  );
}

function superuserSql(sql: string, database = 'postgres') {
  return psql('postgres', secret('POSTGRES_SUPERUSER_PASSWORD'), database, sql);
}

function lines(output: string): string[] {
  const trimmed = output.trim();
  return trimmed === '' ? [] : trimmed.split('\n');
}

const SERVICE_ROLE = `rolname ~ '^(${SERVICES.join('|')})_(migrator|app)$'`;

async function token(username: string, password: string): Promise<Response> {
  const url = `http://127.0.0.1:${context.ports.KEYCLOAK_PORT}/realms/${context.config.name}/protocol/openid-connect/token`;
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'local-dev-cli',
      username,
      password,
    }),
  });
}

beforeAll(() => {
  context = composeContext();
  env = readEnvFile(path.join(context.root, '.env'));
});

describe('published ports', () => {
  it('binds every published port to 127.0.0.1 only', () => {
    const states = parseComposePs(
      compose(context, ['ps', '--format', 'json'], { capture: true }).stdout,
    );
    const publishers = states.flatMap((state) => state.publishers);
    expect(publishers.length).toBeGreaterThan(0);
    for (const publisher of publishers) expect(publisher.url).toBe('127.0.0.1');
  });

  it('accepts TCP connections to PostgreSQL on the configured host port', async () => {
    await new Promise<void>((resolve, reject) => {
      const socket = connect(context.ports.POSTGRES_PORT, '127.0.0.1', () => {
        socket.end();
        resolve();
      });
      socket.on('error', reject);
    });
  });
});

describe('PostgreSQL roles and databases', () => {
  const ROLE_FLAGS_SQL = [
    "SELECT rolname || ':' || (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)",
    'FROM pg_roles',
    "WHERE rolname ~ '_(migrator|app)$' OR rolname = 'keycloak'",
    'ORDER BY rolname COLLATE "C"',
  ].join(' ');

  it('gives every service a migrator and an app role without superuser, BYPASSRLS or role/db creation', () => {
    const result = psql(
      'postgres',
      secret('POSTGRES_SUPERUSER_PASSWORD'),
      'postgres',
      ROLE_FLAGS_SQL,
    );
    expect(result.status, result.stderr).toBe(0);
    const expected = [
      'keycloak',
      ...SERVICES.flatMap((service) => [`${service}_app`, `${service}_migrator`]),
    ]
      .sort()
      .map((role) => `${role}:false`);
    expect(result.stdout.trim().split('\n')).toEqual(expected);
  });

  it('makes each service database owned by its migrator role', () => {
    const result = psql(
      'postgres',
      secret('POSTGRES_SUPERUSER_PASSWORD'),
      'postgres',
      `SELECT datname || ':' || pg_get_userbyid(datdba) FROM pg_database WHERE datname IN (${SERVICES.map((service) => `'${service}'`).join(',')}) ORDER BY 1`,
    );
    expect(result.stdout.trim().split('\n')).toEqual(
      [...SERVICES].sort().map((service) => `${service}:${service}_migrator`),
    );
  });

  it.each(SERVICES)('lets %s_app connect but not create objects in its database', (service) => {
    const password = secret(`${service.toUpperCase()}_APP_PASSWORD`);
    expect(psql(`${service}_app`, password, service, 'SELECT 1').stdout.trim()).toBe('1');
    const create = psql(`${service}_app`, password, service, 'CREATE TABLE should_fail (id int)');
    expect(create.status).not.toBe(0);
    expect(create.stderr).toContain('permission denied for schema public');
  });

  it("refuses an app role access to another service's database", () => {
    const result = psql('tenancy_app', secret('TENANCY_APP_PASSWORD'), 'access', 'SELECT 1');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('permission denied for database');
  });

  it('grants CONNECT only on own databases: each service role to its own, keycloak to keycloak', () => {
    const result = superuserSql(
      [
        "SELECT r.rolname || ':' || d.datname",
        'FROM pg_roles r CROSS JOIN pg_database d',
        `WHERE (r.${SERVICE_ROLE} OR r.rolname = 'keycloak')`,
        'AND d.datallowconn',
        "AND has_database_privilege(r.oid, d.oid, 'CONNECT')",
      ].join(' '),
    );
    expect(result.status, result.stderr).toBe(0);
    const expected = [
      'keycloak:keycloak',
      ...SERVICES.flatMap((service) => [
        `${service}_app:${service}`,
        `${service}_migrator:${service}`,
      ]),
    ].sort();
    // Silo tenants, which other tests and local use provision, add `<service>_<tenant id>`
    // databases (siloDatabaseName, @workspace/db); a service's roles may connect to its own only.
    const ownSilo = new RegExp(`^(${SERVICES.join('|')})_(app|migrator):\\1_[0-9a-f]{32}$`);
    const grants = lines(result.stdout);
    expect(grants.filter((grant) => !ownSilo.test(grant)).sort()).toEqual(expected);
  });

  it('gives no app role the TEMPORARY privilege on any database', () => {
    const result = superuserSql(
      "SELECT r.rolname || ':' || d.datname FROM pg_roles r CROSS JOIN pg_database d WHERE r.rolname ~ '_app$' AND d.datallowconn AND has_database_privilege(r.oid, d.oid, 'TEMPORARY')",
    );
    expect(result.status, result.stderr).toBe(0);
    expect(lines(result.stdout)).toEqual([]);
  });

  it('makes no service role a member of another role', () => {
    const result = superuserSql(
      `SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.member, m.roleid) WHERE r.${SERVICE_ROLE}`,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('0');
  });

  it('sets the timeout policy on every service role', () => {
    const result = superuserSql(
      [
        "SELECT r.rolname || ':' || array_to_string(ARRAY(SELECT unnest(s.setconfig) ORDER BY 1), ',')",
        'FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole',
        `WHERE s.setdatabase = 0 AND r.${SERVICE_ROLE}`,
      ].join(' '),
    );
    expect(result.status, result.stderr).toBe(0);
    const expected = SERVICES.flatMap((service) => [
      `${service}_app:idle_in_transaction_session_timeout=60s,statement_timeout=30s`,
      `${service}_migrator:lock_timeout=5s,statement_timeout=15min`,
    ]).sort();
    expect(lines(result.stdout).sort()).toEqual(expected);
  });

  it.each(SERVICES)('makes %s_migrator the owner of the public schema', (service) => {
    const result = superuserSql(
      "SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'public'",
      service,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(`${service}_migrator`);
  });

  it('lets a migrator create tables that its app role can then use but not drop, truncate or alter', () => {
    const migrator = secret('AUDIT_MIGRATOR_PASSWORD');
    const app = secret('AUDIT_APP_PASSWORD');
    const table = 'infra_test_probe';
    const setup = psql(
      'audit_migrator',
      migrator,
      'audit',
      `DROP TABLE IF EXISTS ${table}; CREATE TABLE ${table} (id int)`,
    );
    expect(setup.status, setup.stderr).toBe(0);
    try {
      const insert = psql(
        'audit_app',
        app,
        'audit',
        `INSERT INTO ${table} VALUES (1) RETURNING id`,
      );
      expect(insert.stdout.trim()).toBe('1');
      expect(psql('audit_app', app, 'audit', `DROP TABLE ${table}`).stderr).toContain(
        'must be owner',
      );
      expect(psql('audit_app', app, 'audit', `TRUNCATE ${table}`).stderr).toContain(
        'permission denied',
      );
      expect(
        psql('audit_app', app, 'audit', `ALTER TABLE ${table} ADD COLUMN extra int`).stderr,
      ).toContain('must be owner');
    } finally {
      psql('audit_migrator', migrator, 'audit', `DROP TABLE IF EXISTS ${table}`);
    }
  });

  it('provisions idempotently: running the provisioning script again succeeds', () => {
    const result = compose(context, ['exec', '-T', 'postgres', 'bash', PROVISION_SCRIPT], {
      capture: true,
    });
    expect(result.status, result.stderr).toBe(0);
  });
});

describe('Keycloak', () => {
  it('issues a token for a fictional local user, with the stable issuer', async () => {
    const response = await token('alice', secret('LOCAL_TEST_USER_PASSWORD'));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { access_token: string };
    const payloadPart = body.access_token.split('.')[1] ?? '';
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as {
      iss: string;
      azp: string;
      preferred_username: string;
    };
    expect(payload.iss).toBe(
      `http://localhost:${context.ports.KEYCLOAK_PORT}/realms/${context.config.name}`,
    );
    expect(payload.azp).toBe('local-dev-cli');
    expect(payload.preferred_username).toBe('alice');
  });

  it('starts the web client login only with its registered redirect URI and PKCE', async () => {
    const authorize = (redirectUri: string, pkce: boolean) =>
      fetch(
        `http://127.0.0.1:${context.ports.KEYCLOAK_PORT}/realms/${context.config.name}/protocol/openid-connect/auth?${String(
          new URLSearchParams({
            client_id: 'web',
            response_type: 'code',
            scope: 'openid',
            redirect_uri: redirectUri,
            state: 'fictional-state',
            ...(pkce
              ? {
                  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
                  code_challenge_method: 'S256',
                }
              : {}),
          }),
        )}`,
        { redirect: 'manual' },
      );
    const callback = `http://localhost:${context.ports.WEB_PORT}/auth/callback`;
    const ok = await authorize(callback, true);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('kc-form-login');
    expect(await (await authorize('http://localhost:1/evil', true)).text()).toContain(
      'Invalid parameter: redirect_uri',
    );
    const withoutPkce = await authorize(callback, false);
    expect(withoutPkce.status).toBe(302);
    expect(withoutPkce.headers.get('location')).toContain('error=invalid_request');
  });

  it('shows the login page with the mounted app theme, in a language asked for (docs/adr/0026), here Turkish', async () => {
    const page = await fetch(
      `http://127.0.0.1:${context.ports.KEYCLOAK_PORT}/realms/${context.config.name}/protocol/openid-connect/auth?${String(
        new URLSearchParams({
          client_id: 'web',
          response_type: 'code',
          scope: 'openid',
          redirect_uri: `http://localhost:${context.ports.WEB_PORT}/auth/callback`,
          state: 'fictional-state',
          code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
          code_challenge_method: 'S256',
          ui_locales: 'tr',
        }),
      )}`,
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    // Selected by the realm file on a fresh database, by infra:up on an older one (next test).
    expect(html).toMatch(/href="[^"]*\/login\/app\/css\/app\.css"/);
    expect(html).toMatch(/<html[^>]* lang="tr"/);
    expect(html).toMatch(/id="kc-page-title">(<!--[^>]*-->)?\s*Oturum aç\s*</);
    const css = /href="([^"]*\/login\/app\/css\/app\.css)"/.exec(html)?.[1] ?? '';
    const sheet = await fetch(new URL(css, `http://127.0.0.1:${context.ports.KEYCLOAK_PORT}`));
    expect(sheet.status).toBe(200);
    expect(await sheet.text()).toContain('--color-primary');
  });

  it('infra:up gives a realm imported before the theme its theme and languages, and changes nothing else', () => {
    const realmName = context.config.name;
    const read = (): Record<string, unknown> => {
      const result = runKcadm(
        context,
        kcadmScript('/opt/keycloak/bin/kcadm.sh get "realms/$1" --config "$cfg"'),
        realmName,
        { capture: true },
      );
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout) as Record<string, unknown>;
    };
    const update = kcadmScript(
      '/opt/keycloak/bin/kcadm.sh update "realms/$1" --config "$cfg" -f -',
    );
    const before = read();
    // The realm as a machine set up before Stage 19 has it: Keycloak's theme, English only.
    const drift = {
      loginTheme: 'base',
      emailTheme: 'base',
      internationalizationEnabled: false,
      supportedLocales: ['en'],
    };
    try {
      expect(runKcadm(context, update, realmName, { input: JSON.stringify(drift) }).status).toBe(0);
      expect(read()).toMatchObject(drift);

      expect(applyRealmLook(context)).toBe(0);
      const after = read();
      const look = readRealmLookFile(context.root, realmName);
      expect(after['loginTheme']).toBe(look.loginTheme);
      expect(after['emailTheme']).toBe(look.emailTheme);
      expect(after['internationalizationEnabled']).toBe(true);
      expect([...z.array(z.string()).parse(after['supportedLocales'])].sort()).toEqual(
        [...look.supportedLocales].sort(),
      );
      expect(after['defaultLocale']).toBe(look.defaultLocale);
      // Everything else is as it was.
      const rest = (realm: Record<string, unknown>): Record<string, unknown> =>
        Object.fromEntries(
          Object.entries(realm).filter(
            ([key]) =>
              ![
                'loginTheme',
                'emailTheme',
                'internationalizationEnabled',
                'supportedLocales',
                'defaultLocale',
              ].includes(key),
          ),
        );
      expect(rest(after)).toEqual(rest(before));
      // Idempotent: a second run succeeds and changes nothing.
      expect(applyRealmLook(context)).toBe(0);
      expect(read()).toEqual(after);
      // A realm that does not exist fails the step (and so infra:up).
      expect(applyRealmLook(context, 'no-such-realm')).not.toBe(0);
    } finally {
      expect(applyRealmLook(context)).toBe(0);
    }
  });

  it('infra:up gives an existing realm its user profile and account roles: nobody changes their own address (docs/adr/0050)', () => {
    const realmName = context.config.name;
    const kcadm = '/opt/keycloak/bin/kcadm.sh';
    const profile = z.looseObject({
      attributes: z.array(
        z.looseObject({
          name: z.string(),
          permissions: z.object({ view: z.array(z.string()), edit: z.array(z.string()) }),
        }),
      ),
    });
    const readProfile = (): z.infer<typeof profile> => {
      const result = runKcadm(
        context,
        kcadmScript(`${kcadm} get users/profile -r "$1" --config "$cfg"`),
        realmName,
        { capture: true },
      );
      expect(result.status, result.stderr).toBe(0);
      return profile.parse(JSON.parse(result.stdout));
    };
    const readRoles = (username = 'alice', client = 'account'): string[] => {
      const result = runKcadm(
        context,
        kcadmScript(`${kcadm} get-roles -r "$1" --config "$cfg" --uusername "$2" --cclientid "$3"`),
        realmName,
        { capture: true, args: [username, client] },
      );
      expect(result.status, result.stderr).toBe(0);
      return z
        .array(z.looseObject({ name: z.string() }))
        .parse(JSON.parse(result.stdout))
        .map((role) => role.name)
        .sort();
    };
    const SERVICE_ACCOUNT = ['service-account-notification-service', 'realm-management'] as const;
    const DIRECTORY_ACCOUNT = ['service-account-directory-service', 'realm-management'] as const;
    const mayEditEmail = (): boolean | undefined =>
      readProfile()
        .attributes.find((attribute) => attribute.name === 'email')
        ?.permissions.edit.includes('user');

    // The realm as a machine set up before Stage 46 has it.
    const before = readProfile();
    const drift = {
      ...before,
      attributes: before.attributes.map((attribute) =>
        attribute.name === 'email'
          ? { ...attribute, permissions: { ...attribute.permissions, edit: ['admin', 'user'] } }
          : attribute,
      ),
    };
    try {
      const update = kcadmScript(`${kcadm} update users/profile -r "$1" --config "$cfg" -f -`);
      expect(runKcadm(context, update, realmName, { input: JSON.stringify(drift) }).status).toBe(0);
      const remove = kcadmScript(
        `${kcadm} remove-roles -r "$1" --config "$cfg" --uusername "$2" --cclientid "$3" --rolename "$4"`,
      );
      for (const args of [
        ['alice', 'account', 'manage-account'],
        [...SERVICE_ACCOUNT, 'manage-users'],
        [...SERVICE_ACCOUNT, 'view-events'],
        [...DIRECTORY_ACCOUNT, 'view-users'],
      ]) {
        expect(runKcadm(context, remove, realmName, { args }).status).toBe(0);
      }
      expect(mayEditEmail()).toBe(true);
      expect(readRoles()).not.toContain('manage-account');
      expect(readRoles(...SERVICE_ACCOUNT)).toEqual([]);
      expect(readRoles(...DIRECTORY_ACCOUNT)).not.toContain('view-users');

      expect(applyRealmAccounts(context)).toBe(0);
      expect(mayEditEmail()).toBe(false);
      expect(readRoles()).toEqual(expect.arrayContaining(['manage-account', 'view-profile']));
      expect(readRoles(...SERVICE_ACCOUNT)).toEqual(['manage-users', 'view-events']);
      expect(readRoles(...DIRECTORY_ACCOUNT)).toEqual(['view-users']);
      // A service account that is missing fails the step; a local user who was deleted does not.
      const give = (username: string): number | null =>
        runKcadm(context, APPLY_USER_ROLE_SCRIPT, realmName, {
          capture: true,
          args: [username, 'account', 'view-profile'],
        }).status;
      expect(give('service-account-nobody-service')).not.toBe(0);
      expect(give('nobody')).toBe(0);
      // Idempotent: a second run succeeds and changes nothing.
      const [after, roles] = [readProfile(), readRoles()];
      expect(applyRealmAccounts(context)).toBe(0);
      expect(readProfile()).toEqual(after);
      expect(readRoles()).toEqual(roles);
      // A realm that does not exist fails the step (and so infra:up).
      expect(applyRealmAccounts(context, 'no-such-realm')).not.toBe(0);
    } finally {
      expect(applyRealmAccounts(context)).toBe(0);
    }
    // Some forty calls of the admin CLI, a few seconds each on a busy machine.
  }, 300_000);

  it('lets a user change their name with their own token, not their address or username (docs/adr/0050)', async () => {
    const realmName = context.config.name;
    const kcadm = '/opt/keycloak/bin/kcadm.sh';
    const username = `account-${randomUUID()}`;
    const own = randomUUID();
    const created = runKcadm(
      context,
      kcadmScript(`${kcadm} create users -r "$1" --config "$cfg" -i -f -`),
      realmName,
      {
        capture: true,
        input: JSON.stringify({
          username,
          email: `${username}@example.test`,
          emailVerified: true,
          enabled: true,
          firstName: 'Account',
          lastName: 'Example',
          credentials: [{ type: 'password', value: own, temporary: false }],
        }),
      },
    );
    expect(created.status, created.stderr).toBe(0);
    const id = z.uuid().parse(created.stdout.trim());
    try {
      const signedIn = await token(username, own);
      expect(signedIn.status).toBe(200);
      const { access_token: bearer } = z
        .object({ access_token: z.string() })
        .parse(await signedIn.json());
      const url = `http://127.0.0.1:${context.ports.KEYCLOAK_PORT}/realms/${realmName}/account/`;
      const headers = {
        authorization: `Bearer ${bearer}`,
        accept: 'application/json',
        'content-type': 'application/json',
      };
      const read = async (): Promise<Record<string, unknown>> => {
        const response = await fetch(url, { headers });
        expect(response.status).toBe(200);
        return z.record(z.string(), z.unknown()).parse(await response.json());
      };
      const change = async (changes: Record<string, unknown>): Promise<number> =>
        (
          await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...(await read()), ...changes }),
          })
        ).status;
      expect(await change({ firstName: 'Changed' })).toBeLessThan(300);
      expect(await read()).toMatchObject({ username, firstName: 'Changed' });
      // Whatever Keycloak answers, neither is stored.
      await change({ email: 'mallory@example.test' });
      await change({ username: 'mallory' });
      expect(await read()).toMatchObject({ username, email: `${username}@example.test` });
    } finally {
      const removed = runKcadm(
        context,
        kcadmScript(`${kcadm} delete "users/$2" -r "$1" --config "$cfg"`),
        realmName,
        { args: [id] },
      );
      expect(removed.status).toBe(0);
    }
  });

  it.each([
    // It has password emails sent (docs/adr/0050), and reads account changes (docs/adr/0053).
    {
      client: 'notification-service',
      key: 'NOTIFICATION_CLIENT_SECRET',
      changes: true,
      events: 200,
    },
    // It reads members' names (docs/adr/0052).
    { client: 'directory-service', key: 'DIRECTORY_CLIENT_SECRET', changes: false, events: 403 },
  ])('gives $client its rights, and no more', async ({ client, key, changes, events }) => {
    // Its token reaches Keycloak's admin API only, not the services.
    const base = `http://127.0.0.1:${context.ports.KEYCLOAK_PORT}`;
    const realm = `${base}/realms/${context.config.name}`;
    const answer = await fetch(`${realm}/protocol/openid-connect/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: client,
        client_secret: secret(key),
      }),
    });
    expect(answer.status).toBe(200);
    const { access_token: token } = z
      .object({ access_token: z.string() })
      .parse(await answer.json());
    const { aud } = z
      .object({ aud: z.union([z.string(), z.array(z.string())]).optional() })
      .parse(JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')));
    expect([aud ?? []].flat()).not.toContain('api');
    const admin = async (resource: string): Promise<number> =>
      (
        await fetch(`${base}/admin/realms/${context.config.name}${resource}`, {
          headers: { authorization: `Bearer ${token}` },
        })
      ).status;
    expect(await admin('/users?max=1')).toBe(200);
    expect(await admin('/clients')).toBe(403);
    expect(await admin('/events?max=1')).toBe(events);
    expect(await admin('/admin-events?max=1')).toBe(events);
    // Alice as she is, written back: Keycloak looks for the user first and for the right after.
    const users = `${base}/admin/realms/${context.config.name}/users`;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const [alice] = z
      .tuple([z.looseObject({ id: z.uuid() })])
      .parse(await (await fetch(`${users}?username=alice&exact=true`, { headers })).json());
    const change = await fetch(`${users}/${alice.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(alice),
    });
    expect(change.status).toBe(changes ? 204 : 403);
  });

  it('gives notifier-service a token for the services, and no right in Keycloak (docs/adr/0069)', async () => {
    const base = `http://127.0.0.1:${context.ports.KEYCLOAK_PORT}`;
    const answer = await fetch(
      `${base}/realms/${context.config.name}/protocol/openid-connect/token`,
      {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: 'notifier-service',
          client_secret: secret('NOTIFIER_CLIENT_SECRET'),
        }),
      },
    );
    expect(answer.status).toBe(200);
    const { access_token: token } = z
      .object({ access_token: z.string() })
      .parse(await answer.json());
    const { aud } = z
      .object({ aud: z.union([z.string(), z.array(z.string())]) })
      .parse(JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')));
    expect([aud].flat()).toContain('api');
    const users = await fetch(`${base}/admin/realms/${context.config.name}/users?max=1`, {
      headers: { authorization: `Bearer ${token}` },
    });
    // 401, not 403: without the scope `kc-admin-api`, which the two clients above have, the Admin API
    // takes none of its tokens. The same request gives them 200.
    expect(users.status).toBe(401);
  });

  it('gets what two-factor authentication needs, also a realm set up before it (docs/adr/0053)', () => {
    const realmName = context.config.name;
    const kcadm = '/opt/keycloak/bin/kcadm.sh';
    const read = (script: string): unknown => {
      const result = runKcadm(context, script, realmName, { capture: true });
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    };
    const realmFields = (): unknown =>
      z
        .object({
          bruteForceProtected: z.boolean(),
          failureFactor: z.number(),
          eventsEnabled: z.boolean(),
          eventsExpiration: z.number(),
          enabledEventTypes: z.array(z.string()),
        })
        .transform((realm) => ({
          ...realm,
          enabledEventTypes: [...realm.enabledEventTypes].sort(),
        }))
        .parse(read(kcadmScript(`${kcadm} get "realms/$1" --config "$cfg"`)));
    const steps = z.array(
      z.looseObject({ providerId: z.string().optional(), requirement: z.string() }),
    );
    const recoveryStep = () =>
      steps
        .parse(read(READ_BROWSER_FLOW_SCRIPT))
        .find((step) => step.providerId === RECOVERY_CODE_STEP);
    const totpAction = (): unknown =>
      z
        .object({ config: z.record(z.string(), z.string()) })
        .parse(
          read(
            kcadmScript(
              `${kcadm} get authentication/required-actions/CONFIGURE_TOTP/config -r "$1" --config "$cfg"`,
            ),
          ),
        ).config['add-recovery-codes'];
    const change = (script: string, input: unknown): void => {
      const { status } = runKcadm(context, script, realmName, { input: JSON.stringify(input) });
      expect(status).toBe(0);
    };
    try {
      // The realm as a machine set up before Stage 49 has it.
      change(APPLY_REALM_LOOK_SCRIPT, {
        failureFactor: 30,
        bruteForceProtected: false,
        eventsEnabled: false,
        eventsExpiration: 60,
        enabledEventTypes: [],
      });
      change(APPLY_BROWSER_STEP_SCRIPT, { ...recoveryStep(), requirement: 'DISABLED' });
      change(APPLY_TOTP_ACTION_SCRIPT, { config: { 'add-recovery-codes': 'false' } });
      expect(recoveryStep()?.requirement).toBe('DISABLED');

      // Twice: the second run finds nothing to change.
      for (let run = 0; run < 2; run += 1) {
        expect(applyTwoFactor(context)).toBe(0);
        expect(recoveryStep()?.requirement).toBe('ALTERNATIVE');
        expect(totpAction()).toBe('true');
        expect(realmFields()).toEqual({
          bruteForceProtected: true,
          failureFactor: 10,
          eventsEnabled: true,
          eventsExpiration: 604_800,
          enabledEventTypes: ['REMOVE_CREDENTIAL', 'UPDATE_CREDENTIAL'],
        });
      }
      expect(applyTwoFactor(context, 'no-such-realm')).not.toBe(0);
    } finally {
      expect(applyTwoFactor(context)).toBe(0);
    }
  }, 300_000);

  it('asks for a recent sign-in before its two-factor pages (docs/adr/0053)', () => {
    for (const action of ['CONFIGURE_TOTP', 'CONFIGURE_RECOVERY_AUTHN_CODES']) {
      const result = runKcadm(
        context,
        kcadmScript(
          '/opt/keycloak/bin/kcadm.sh get "authentication/required-actions/$2/config" -r "$1" --config "$cfg"',
        ),
        context.config.name,
        { capture: true, args: [action] },
      );
      expect(result.status, result.stderr).toBe(0);
      const { config } = z
        .object({ config: z.record(z.string(), z.string()).nullish() })
        .parse(JSON.parse(result.stdout));
      // Seconds; Keycloak's default when it is not set.
      expect(Number(config?.['max_auth_age'] ?? 300), action).toBe(300);
    }
  });

  it('locks an account after a few wrong authenticator codes (docs/adr/0053)', async () => {
    const realmName = context.config.name;
    const kcadm = '/opt/keycloak/bin/kcadm.sh';
    const username = `codes-${randomUUID()}`;
    const own = randomUUID();
    const key = randomUUID().slice(0, 20);
    const codeAt = (ms: number): string => {
      const counter = Buffer.alloc(8);
      counter.writeBigUInt64BE(BigInt(Math.floor(ms / 30_000)));
      const mac = createHmac('sha1', key).update(counter).digest();
      const start = (mac.at(-1) ?? 0) & 15;
      return String((mac.readUInt32BE(start) & 0x7fffffff) % 1_000_000).padStart(6, '0');
    };
    const signIn = async (totp: string): Promise<string> => {
      const realm = `http://127.0.0.1:${context.ports.KEYCLOAK_PORT}/realms/${realmName}`;
      const response = await fetch(`${realm}/protocol/openid-connect/token`, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'password',
          client_id: 'local-dev-cli',
          username,
          password: own,
          totp,
        }),
      });
      const { error, error_description: reason } = z
        .looseObject({ error: z.string().optional(), error_description: z.string().optional() })
        .parse(await response.json());
      return [response.status, error, reason].filter(Boolean).join(' ');
    };
    const created = runKcadm(
      context,
      kcadmScript(`${kcadm} create users -r "$1" --config "$cfg" -i -f -`),
      realmName,
      {
        capture: true,
        input: JSON.stringify({
          username,
          email: `${username}@example.test`,
          emailVerified: true,
          enabled: true,
          firstName: 'Codes',
          lastName: 'Example',
          credentials: [
            { type: 'password', value: own, temporary: false },
            {
              type: 'otp',
              secretData: JSON.stringify({ value: key }),
              credentialData: JSON.stringify({
                subType: 'totp',
                digits: 6,
                counter: 0,
                period: 30,
                algorithm: 'HmacSHA1',
              }),
            },
          ],
        }),
      },
    );
    expect(created.status, created.stderr).toBe(0);
    const id = z.uuid().parse(created.stdout.trim());
    try {
      expect(await signIn(codeAt(Date.now()))).toBe('200');
      const right = new Set([-1, 0, 1, 2, 3].map((step) => codeAt(Date.now() + step * 30_000)));
      const wrong = ['000000', '111111', '222222', '333333', '444444', '555555'].find(
        (code) => !right.has(code),
      );
      const refused = '400 invalid_grant Invalid user credentials';
      const locked = (): boolean => {
        const state = runKcadm(
          context,
          kcadmScript(
            `${kcadm} get "attack-detection/brute-force/users/$2" -r "$1" --config "$cfg"`,
          ),
          realmName,
          { capture: true, args: [id] },
        );
        return z.looseObject({ disabled: z.boolean() }).parse(JSON.parse(state.stdout)).disabled;
      };
      const fail = async (times: number): Promise<void> => {
        for (let attempt = 0; attempt < times; attempt += 1) {
          expect(await signIn(wrong ?? ''), `attempt ${String(attempt)}`).toBe(refused);
          // Two failures within a second lock an account by another rule of Keycloak.
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
      };
      await fail(9);
      expect(locked()).toBe(false);
      await fail(1);
      expect(locked()).toBe(true);
      // The next code is right and unused, but the account waits.
      expect(await signIn(codeAt(Date.now() + 30_000))).toBe(refused);
    } finally {
      const removed = runKcadm(
        context,
        kcadmScript(`${kcadm} delete "users/$2" -r "$1" --config "$cfg"`),
        realmName,
        { args: [id] },
      );
      expect(removed.status).toBe(0);
    }
  });

  it.each([
    ['de', 'Passwort zurücksetzen', 'Neues Passwort festlegen', '12 Stunden'],
    ['tr', 'Şifrenizi sıfırlayın', 'Yeni şifre seç', '12 saat'],
  ])(
    'sends its password email through the mail server of .env, in the app theme and the language of the reader, %s (docs/adr/0048)',
    async (locale, subject, action, expiry) => {
      const realmName = context.config.name;
      const username = `mail-${randomUUID()}`;
      const address = `${username}@example.test`;
      const kcadm = '/opt/keycloak/bin/kcadm.sh';
      let id: string | undefined;
      try {
        // The realm as another provider left it, with a login; then Mailpit, whatever .env chooses.
        const drift = {
          smtpServer: {
            host: 'mail.example.test',
            port: '465',
            auth: 'true',
            user: 'old',
            from: 'old@example.test',
          },
        };
        const drifted = runKcadm(
          context,
          kcadmScript(`${kcadm} update "realms/$1" --config "$cfg" -f -`),
          realmName,
          { input: JSON.stringify(drift) },
        );
        expect(drifted.status).toBe(0);
        expect(applyRealmEmail(context, {})).toBe(0);
        const realm = runKcadm(
          context,
          kcadmScript(`${kcadm} get "realms/$1" --config "$cfg"`),
          realmName,
          { capture: true },
        );
        const { smtpServer } = z
          .object({ smtpServer: z.record(z.string(), z.string()) })
          .parse(JSON.parse(realm.stdout));
        expect(smtpServer).toMatchObject({ host: 'mailpit', auth: 'false' });
        expect(smtpServer).not.toHaveProperty('user');
        const created = runKcadm(
          context,
          kcadmScript(`${kcadm} create users -r "$1" --config "$cfg" -i -f -`),
          realmName,
          {
            capture: true,
            input: JSON.stringify({
              username,
              email: address,
              emailVerified: true,
              enabled: true,
              firstName: 'Mail',
              lastName: 'Example',
              attributes: { locale: [locale] },
            }),
          },
        );
        expect(created.status, created.stderr).toBe(0);
        id = z.uuid().parse(created.stdout.trim());
        const sent = runKcadm(
          context,
          kcadmScript(
            `${kcadm} update "users/$2/execute-actions-email" -r "$1" --config "$cfg" -n -f -`,
          ),
          realmName,
          { capture: true, args: [id], input: JSON.stringify(['UPDATE_PASSWORD']) },
        );
        expect(sent.status, sent.stderr).toBe(0);
        const mailpit = `http://127.0.0.1:${context.ports.MAILPIT_UI_PORT}/api/v1`;
        const list = z.object({ messages: z.array(z.object({ ID: z.string() })) });
        const found = await vi.waitFor(
          async () => {
            const query = new URLSearchParams({ query: `to:${address}` });
            const response = await fetch(`${mailpit}/search?${String(query)}`);
            const [message] = list.parse(await response.json()).messages;
            if (message === undefined) throw new Error('no email yet');
            return message.ID;
          },
          { timeout: 15_000, interval: 250 },
        );
        const message = z
          .object({ Subject: z.string(), HTML: z.string(), Text: z.string() })
          .parse(await (await fetch(`${mailpit}/message/${found}`)).json());
        expect(message.Subject).toBe(subject);
        for (const body of [message.HTML, message.Text]) {
          expect(body).toContain(action);
          expect(body).toContain('/login-actions/action-token?key=');
          // No message key or marker is left untranslated.
          expect(body).not.toMatch(/passwordReset|MARK|\$\{/);
        }
        expect(message.HTML).toContain(`lang="${locale}"`);
        expect(message.Text).toContain(expiry);
      } finally {
        const restored = applyRealmEmail(context, env);
        if (id !== undefined) {
          const removed = runKcadm(
            context,
            kcadmScript(`${kcadm} delete "users/$2" -r "$1" --config "$cfg"`),
            realmName,
            { args: [id] },
          );
          expect(removed.status).toBe(0);
        }
        expect(restored).toBe(0);
      }
    },
  );

  it('rejects a wrong password', async () => {
    const response = await token('bob', 'definitely-not-the-password');
    // RFC 6749 section 5.2: invalid_grant is a 400 response.
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe('invalid_grant');
  });
});

/**
 * Runs redis-cli inside the redis container as `user` (or without a user). The password travels in
 * the environment of the docker process (REDISCLI_AUTH), never on a command line.
 */
function redis(user: string | undefined, password: string | undefined, ...args: string[]) {
  return compose(
    context,
    [
      'exec',
      '-T',
      ...(password === undefined ? [] : ['-e', 'REDISCLI_AUTH']),
      'redis',
      'redis-cli',
      '--no-auth-warning',
      ...(user === undefined ? [] : ['--user', user]),
      ...args,
    ],
    { capture: true, env: password === undefined ? {} : { REDISCLI_AUTH: password } },
  );
}

describe('Redis', () => {
  const webKey = (suffix: string) => `${context.config.name}:web:infra-test:${suffix}`;

  it('refuses commands without authentication: the default user is off', () => {
    expect(redis(undefined, undefined, 'PING').stdout).toContain('NOAUTH');
  });

  it('answers the administrator from .env', () => {
    expect(redis('admin', secret('REDIS_ADMIN_PASSWORD'), 'PING').stdout.trim()).toBe('PONG');
  });

  it("lets the web user use keys under '<project>:web:' only", () => {
    const password = secret('REDIS_WEB_PASSWORD');
    try {
      expect(redis('web', password, 'SET', webKey('probe'), '1', 'PX', '60000').stdout.trim()).toBe(
        'OK',
      );
      expect(redis('web', password, 'GET', webKey('probe')).stdout.trim()).toBe('1');
      expect(redis('web', password, 'SET', 'other:probe', '1').stdout).toContain('NOPERM');
      expect(redis('web', password, 'GET', `${context.config.name}:other:probe`).stdout).toContain(
        'NOPERM',
      );
    } finally {
      redis('admin', secret('REDIS_ADMIN_PASSWORD'), 'DEL', webKey('probe'));
    }
  });

  it.each([
    ['FLUSHALL'],
    ['KEYS', '*'],
    ['SCAN', '0'],
    ['CONFIG', 'GET', 'requirepass'],
    ['ACL', 'LIST'],
    ['FUNCTION', 'FLUSH'],
    ['FUNCTION', 'LIST'],
    ['SCRIPT', 'FLUSH'],
    ['SCRIPT', 'KILL'],
    ['FCALL', 'f', '0'],
    ['DBSIZE'],
    ['SELECT', '1'],
    ['INFO'],
  ])('refuses the web user the command %s', (...command) => {
    expect(redis('web', secret('REDIS_WEB_PASSWORD'), ...command).stdout).toContain('NOPERM');
  });

  it('applies the key boundary inside scripts too', () => {
    const password = secret('REDIS_WEB_PASSWORD');
    expect(
      redis('web', password, 'EVAL', "return redis.call('GET', KEYS[1])", '1', 'other:probe')
        .stdout,
    ).toContain('No permissions to access a key');
    expect(
      redis('web', password, 'EVAL', "return redis.call('GET', 'other:probe')", '0').stdout,
    ).toContain('No permissions to access a key');
  });

  it('never evicts keys: a full Redis refuses writes instead of dropping sessions', () => {
    expect(
      redis(
        'admin',
        secret('REDIS_ADMIN_PASSWORD'),
        'CONFIG',
        'GET',
        'maxmemory-policy',
      ).stdout.trim(),
    ).toBe('maxmemory-policy\nnoeviction');
  });

  it('runs as an unprivileged user and persists to an append-only file', () => {
    expect(
      compose(context, ['exec', '-T', 'redis', 'id', '-u'], { capture: true }).stdout.trim(),
    ).toBe('999');
    expect(
      redis('admin', secret('REDIS_ADMIN_PASSWORD'), 'CONFIG', 'GET', 'appendonly').stdout.trim(),
    ).toBe('appendonly\nyes');
  });
});

describe('RabbitMQ', () => {
  it('answers on the management API with the administrator from .env', async () => {
    const response = await fetch(
      `http://127.0.0.1:${context.ports.RABBITMQ_MANAGEMENT_PORT}/api/overview`,
      {
        headers: {
          authorization: basicAuth(secret('RABBITMQ_USER'), secret('RABBITMQ_PASSWORD')),
        },
      },
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { rabbitmq_version: string }).rabbitmq_version).toMatch(
      /^4\.4\./,
    );
  });

  async function management(apiPath: string): Promise<unknown> {
    const response = await fetch(
      `http://127.0.0.1:${context.ports.RABBITMQ_MANAGEMENT_PORT}/api${apiPath}`,
      {
        headers: {
          authorization: basicAuth(secret('RABBITMQ_USER'), secret('RABBITMQ_PASSWORD')),
        },
      },
    );
    expect(response.status).toBe(200);
    return response.json();
  }

  it('runs with the message size limit of infra/rabbitmq/rabbitmq.conf', () => {
    const settings = readFileSync(
      path.join(import.meta.dirname, '../../../infra/rabbitmq/rabbitmq.conf'),
      'utf8',
    );
    const limit = /^max_message_size = (\d+)$/m.exec(settings)?.[1];
    const running = compose(
      context,
      [
        ...['exec', '-T', 'rabbitmq', 'rabbitmqctl', '-q', 'eval'],
        'application:get_env(rabbit, max_message_size).',
      ],
      { capture: true },
    );
    expect(running.status, running.stderr).toBe(0);
    expect(running.stdout.trim()).toBe(`{ok,${String(limit)}}`);
  });

  it('has the durable events topic exchange (infra/rabbitmq/definitions.json)', async () => {
    expect(await management('/exchanges/%2F/events')).toMatchObject({
      name: 'events',
      type: 'topic',
      durable: true,
      auto_delete: false,
      internal: false,
    });
  });

  it('gives every service a user without tags, limited to its own resources and event types', async () => {
    const users = (await management('/users')) as { name: string; tags: string[] }[];
    const permissions = (await management('/permissions')) as {
      user: string;
      vhost: string;
      configure: string;
      write: string;
      read: string;
    }[];
    const topicPermissions = (await management('/topic-permissions')) as {
      user: string;
      exchange: string;
      write: string;
      read: string;
    }[];
    for (const service of SERVICES) {
      expect(users.find((user) => user.name === service)?.tags).toEqual([]);
      expect(permissions.filter((entry) => entry.user === service)).toEqual([
        {
          user: service,
          vhost: '/',
          configure: `^${service}\\..*$`,
          write: `^(events|${service}\\..*)$`,
          read: `^(events|${service}\\..*)$`,
        },
      ]);
      expect(
        topicPermissions
          .filter((entry) => entry.user === service)
          .map(({ exchange, write, read }) => ({ exchange, write, read })),
      ).toEqual([{ exchange: 'events', write: `^${service}\\.`, read: '.*' }]);
    }
  });

  it('authenticates a service user with its password from the env file, and refuses a wrong one', () => {
    // The password goes through standard input, never on a command line.
    const authenticate = (user: string, password: string): number | null =>
      compose(context, ['exec', '-T', 'rabbitmq', 'rabbitmqctl', '-q', 'authenticate_user', user], {
        capture: true,
        input: `${password}\n`,
      }).status;
    expect(authenticate('tenancy', secret('RABBITMQ_TENANCY_PASSWORD'))).toBe(0);
    expect(authenticate('tenancy', 'wrong-password')).not.toBe(0);
  });
});

describe('The Grafana Cloud overlay (docs/adr/0028)', () => {
  // `docker compose config` resolves every variable, .env's secrets too: the output is only
  // compared, never printed.
  const FICTIONAL = {
    GRAFANA_CLOUD_OTLP_ENDPOINT: 'https://otlp-gateway.example.test/otlp',
    GRAFANA_CLOUD_INSTANCE_ID: '123456',
    GRAFANA_CLOUD_API_TOKEN: 'fictional-grafana-cloud-token',
  };
  const serviceSchema = z.object({
    command: z.array(z.string()).optional(),
    volumes: z
      .array(
        z.object({ source: z.string(), target: z.string(), read_only: z.boolean().optional() }),
      )
      .default([]),
    environment: z.record(z.string(), z.string().nullable()).default({}),
  });

  function config(grafanaCloud: boolean): Record<string, unknown> {
    const result = compose({ ...context, grafanaCloud }, ['config', '--format', 'json'], {
      capture: true,
      env: FICTIONAL,
    });
    // stderr may name a file or a key, never a value; stdout holds values and is not shown.
    expect(result.status, result.stderr).toBe(0);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      // A SyntaxError would quote the output, which holds .env's values.
      throw new Error('docker compose config did not print JSON');
    }
    return z.object({ services: z.record(z.string(), z.unknown()) }).parse(parsed).services;
  }

  it('changes only the collector: both configuration files mounted read-only, both passed, the keys set', () => {
    const off = config(false);
    const on = config(true);
    expect(Object.keys(on).sort()).toEqual(Object.keys(off).sort());
    const changed = Object.keys(on).filter(
      (name) => JSON.stringify(on[name]) !== JSON.stringify(off[name]),
    );
    expect(changed).toEqual(['otel-collector']);

    const before = serviceSchema.parse(off['otel-collector']);
    const after = serviceSchema.parse(on['otel-collector']);
    const mounts = after.volumes.map((volume) => [volume.target, volume.read_only === true]);
    expect(mounts).toEqual(
      expect.arrayContaining([
        ['/etc/otelcol/config.yaml', true],
        ['/etc/otelcol/grafana-cloud.yaml', true],
      ]),
    );
    expect(after.volumes.length).toBe(before.volumes.length + 1);
    const exportMount = after.volumes.find(
      (volume) => volume.target === '/etc/otelcol/grafana-cloud.yaml',
    );
    expect(exportMount?.source.replaceAll('\\', '/')).toMatch(
      /\/infra\/otel-collector\/grafana-cloud\.yaml$/,
    );
    expect(after.command).toEqual([
      ...(before.command ?? []),
      '--config=/etc/otelcol/grafana-cloud.yaml',
    ]);
    expect(Object.keys(after.environment).sort()).toEqual(
      [...Object.keys(before.environment), ...Object.keys(FICTIONAL)].sort(),
    );
    expect(after.environment['GRAFANA_CLOUD_OTLP_ENDPOINT']).toBe(
      FICTIONAL.GRAFANA_CLOUD_OTLP_ENDPOINT,
    );
  });
});

describe('Observability', () => {
  it('accepts OTLP over HTTP at the collector', async () => {
    const response = await fetch(`http://127.0.0.1:${context.ports.OTEL_HTTP_PORT}/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resourceSpans: [] }),
    });
    expect(response.status).toBe(200);
  });

  it.each(['prometheus', 'loki', 'tempo'])(
    'has a healthy provisioned %s datasource in Grafana',
    async (uid) => {
      const response = await fetch(
        `http://127.0.0.1:${context.ports.GRAFANA_PORT}/api/datasources/uid/${uid}/health`,
        {
          headers: {
            authorization: basicAuth(
              secret('GRAFANA_ADMIN_USER'),
              secret('GRAFANA_ADMIN_PASSWORD'),
            ),
          },
        },
      );
      const body = (await response.json()) as { status?: string; message?: string };
      expect(body.status, body.message).toBe('OK');
    },
  );
});

/** GET from Grafana's API with the local admin login; the parsed JSON body. */
async function grafana(pathAndQuery: string): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${context.ports.GRAFANA_PORT}${pathAndQuery}`, {
    headers: {
      authorization: basicAuth(secret('GRAFANA_ADMIN_USER'), secret('GRAFANA_ADMIN_PASSWORD')),
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(10_000),
  });
  expect(response.status, pathAndQuery).toBe(200);
  return response.json();
}

/** A call to RabbitMQ's management API with the administrator from .env. */
async function rabbitManagement(method: string, apiPath: string, body?: unknown): Promise<void> {
  const response = await fetch(
    `http://127.0.0.1:${context.ports.RABBITMQ_MANAGEMENT_PORT}/api${apiPath}`,
    {
      method,
      headers: {
        authorization: basicAuth(secret('RABBITMQ_USER'), secret('RABBITMQ_PASSWORD')),
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  expect(response.status, `${method} ${apiPath}`).toBeLessThan(300);
}

/** Runs PromQL through Grafana's Prometheus data source; throws when Prometheus refuses it. */
async function promql(
  query: string,
): Promise<{ metric: Record<string, string>; value: unknown }[]> {
  const body = (await grafana(
    `/api/datasources/proxy/uid/prometheus/api/v1/query?${new URLSearchParams({ query }).toString()}`,
  )) as { status: string; data: { result: { metric: Record<string, string>; value: unknown }[] } };
  expect(body.status, query).toBe('success');
  return body.data.result;
}

const DASHBOARD_UID = 'services-overview';
const ALERT_RULE_UIDS = ['dead-letters-waiting', 'server-errors-high'];

interface Panel {
  readonly title: string;
  readonly datasource: { readonly uid: string };
  readonly targets: readonly { readonly expr: string }[];
}

describe('Logs through the collector', () => {
  // Loki refuses writes, with "Ingester is shutting down", when the disk under its write-ahead log
  // is more than 90 % full; it still answers queries. Only a write read back shows that it ingests.
  it('stores a log record sent to the collector in Loki, where Grafana finds it', async () => {
    // The record stays in Loki (it has no per-line delete) until retention removes it; nothing
    // queries the `infra-test` stream but this test.
    const marker = `fictional-infra-test-${randomUUID()}`;
    const pushed = await fetch(`http://127.0.0.1:${context.ports.OTEL_HTTP_PORT}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resourceLogs: [
          {
            resource: {
              attributes: [{ key: 'service.name', value: { stringValue: 'infra-test' } }],
            },
            scopeLogs: [
              {
                logRecords: [
                  {
                    timeUnixNano: String(BigInt(Date.now()) * 1_000_000n),
                    severityText: 'INFO',
                    body: { stringValue: marker },
                  },
                ],
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    expect(pushed.status).toBe(200);

    await vi.waitFor(
      async () => {
        const end = BigInt(Date.now()) * 1_000_000n;
        const search = new URLSearchParams({
          query: `{service_name="infra-test"} |= "${marker}"`,
          start: String(end - 600n * 1_000_000_000n),
          end: String(end),
          limit: '10',
        }).toString();
        const body = (await grafana(
          `/api/datasources/proxy/uid/loki/loki/api/v1/query_range?${search}`,
        )) as { data: { result: { values: [string, string][] }[] } };
        const lines = body.data.result.flatMap((stream) => stream.values.map(([, line]) => line));
        expect(lines, 'the record in Loki (see the collector log if Loki refused it)').toContain(
          marker,
        );
      },
      { timeout: 60_000, interval: 2000 },
    );
  }, 90_000);
});

describe('Dashboards and alerts (provisioned from infra/grafana)', () => {
  it('provisions the services dashboard from its file, with panels on the provisioned data sources', async () => {
    const body = (await grafana(`/api/dashboards/uid/${DASHBOARD_UID}`)) as {
      meta: { provisioned: boolean };
      dashboard: { panels: Panel[] };
    };
    expect(body.meta.provisioned).toBe(true);
    expect(body.dashboard.panels.length).toBeGreaterThan(0);
    for (const panel of body.dashboard.panels) {
      expect(['prometheus', 'loki', 'tempo'], panel.title).toContain(panel.datasource.uid);
    }
  });

  it('has only PromQL that Prometheus accepts in the dashboard', async () => {
    const body = (await grafana(`/api/dashboards/uid/${DASHBOARD_UID}`)) as {
      dashboard: { panels: Panel[] };
    };
    const queries = body.dashboard.panels
      .filter((panel) => panel.datasource.uid === 'prometheus')
      .flatMap((panel) => panel.targets.map((target) => target.expr));
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) await promql(query);
  });

  it('has only LogQL that Loki accepts in the dashboard, with a tenant filled in', async () => {
    const body = (await grafana(`/api/dashboards/uid/${DASHBOARD_UID}`)) as {
      dashboard: { panels: Panel[] };
    };
    const queries = body.dashboard.panels
      .filter((panel) => panel.datasource.uid === 'loki')
      .flatMap((panel) => panel.targets.map((target) => target.expr));
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query).toContain('${tenant:regex}');
      const filled = query.split('${tenant:regex}').join('5b7d9f1a-3c5e-4a7c-9e1b-3d5f7a9c1e30');
      const search = new URLSearchParams({ query: filled, limit: '1' }).toString();
      const result = (await grafana(
        `/api/datasources/proxy/uid/loki/loki/api/v1/query_range?${search}`,
      )) as { status: string };
      expect(result.status, filled).toBe('success');
    }
  });

  it('provisions the alert rules from the file, and Grafana evaluates each without error', async () => {
    const rules = (await grafana('/api/v1/provisioning/alert-rules')) as {
      uid: string;
      provenance: string;
    }[];
    for (const uid of ALERT_RULE_UIDS) {
      expect(rules.find((rule) => rule.uid === uid)?.provenance, uid).toBe('file');
    }
    // Rules are evaluated every minute; wait for a first evaluation of each.
    await vi.waitFor(
      async () => {
        const state = (await grafana('/api/prometheus/grafana/api/v1/rules')) as {
          data: { groups: { rules: { name: string; health: string; lastError?: string }[] }[] };
        };
        const healths = state.data.groups
          .flatMap((group) => group.rules)
          .map(
            (rule) => `${rule.name}: ${rule.health}${rule.lastError ? ` (${rule.lastError})` : ''}`,
          );
        expect(healths).toEqual(
          expect.arrayContaining(['Dead letters waiting: ok', 'Server errors above 5 %: ok']),
        );
      },
      { timeout: 150_000, interval: 5000 },
    );
  }, 180_000);

  it('scrapes per-queue depth from RabbitMQ, which the dead-letter alert needs', async () => {
    await vi.waitFor(
      async () => {
        const up = await promql('up{job="rabbitmq-queues"}');
        expect(up.map((series) => series.value)).toEqual([[expect.anything(), '1']]);
      },
      { timeout: 60_000, interval: 3000 },
    );
  }, 90_000);

  it("scrapes the collector's own export counters, which show what each exporter sent", async () => {
    await vi.waitFor(
      async () => {
        const up = await promql('up{job="otel-collector"}');
        expect(up.map((series) => series.value)).toEqual([[expect.anything(), '1']]);
        // Per exporter from the start; the sent and failed counters (otelcol_exporter_sent_spans,
        // otelcol_exporter_send_failed_spans, …) appear with the first data.
        const queues = await promql('count by (exporter) (otelcol_exporter_queue_capacity)');
        expect(queues.map((series) => series.metric['exporter'])).toEqual(
          expect.arrayContaining(['otlp/tempo', 'otlphttp/loki', 'otlphttp/prometheus']),
        );
      },
      { timeout: 60_000, interval: 3000 },
    );
  }, 90_000);

  it("finds a message in a dead-letter queue with the alert's own query, by queue", async () => {
    const rules = (await grafana('/api/v1/provisioning/alert-rules/dead-letters-waiting')) as {
      data: { refId: string; model: { expr?: string } }[];
    };
    const query = rules.data.find((item) => item.refId === 'A')?.model.expr;
    if (query === undefined) throw new Error('the dead-letter rule has no query A');
    const queue = `fictional-${randomUUID()}.dlq`;
    const vhostQueue = `/queues/%2F/${encodeURIComponent(queue)}`;
    await rabbitManagement('PUT', vhostQueue, { durable: true, auto_delete: false });
    try {
      await rabbitManagement('POST', '/exchanges/%2F/amq.default/publish', {
        properties: {},
        routing_key: queue,
        payload: 'fictional dead letter',
        payload_encoding: 'string',
      });
      await vi.waitFor(
        async () => {
          const series = await promql(query);
          expect(series.find((item) => item.metric['queue'] === queue)?.value).toEqual([
            expect.anything(),
            '1',
          ]);
        },
        { timeout: 75_000, interval: 3000 },
      );
    } finally {
      await rabbitManagement('DELETE', vhostQueue);
    }
  }, 100_000);
});

describe('Mailpit', () => {
  it('serves its API', async () => {
    const response = await fetch(`http://127.0.0.1:${context.ports.MAILPIT_UI_PORT}/api/v1/info`);
    expect(response.status).toBe(200);
  });
});
