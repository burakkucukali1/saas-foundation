// Integration tests against the running local infrastructure: `pnpm env:init && pnpm infra:up`, then
// `pnpm infra:test`. Credentials come from .env and are never printed.
import { connect } from 'node:net';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  compose,
  composeContext,
  parseComposePs,
  PROVISION_SCRIPT,
  type ComposeContext,
} from '../src/infra/compose.ts';
import { readEnvFile } from '../src/infra/env-file.ts';

const SERVICES = ['tenancy', 'access', 'entitlement', 'audit', 'notification'] as const;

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

const SERVICE_ROLE = "rolname ~ '^(tenancy|access|entitlement|audit|notification)_(migrator|app)$'";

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
      "SELECT datname || ':' || pg_get_userbyid(datdba) FROM pg_database WHERE datname IN ('tenancy','access','entitlement','audit','notification') ORDER BY 1",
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
    expect(lines(result.stdout).sort()).toEqual(expected);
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

  it('rejects a wrong password', async () => {
    const response = await token('bob', 'definitely-not-the-password');
    // RFC 6749 section 5.2: invalid_grant is a 400 response.
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe('invalid_grant');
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

describe('Mailpit', () => {
  it('serves its API', async () => {
    const response = await fetch(`http://127.0.0.1:${context.ports.MAILPIT_UI_PORT}/api/v1/info`);
    expect(response.status).toBe(200);
  });
});
