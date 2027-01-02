import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  createPool,
  runMigrations,
  siloDatabaseName,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import {
  startConsumer,
  startOutboxRelay,
  type Consumer,
  type OutboxRelay,
} from '@workspace/messaging';
import {
  PLACEMENT_CONSUMER,
  placementHandlers,
  readPlacement,
  tenantPools,
} from '@workspace/tenancy';
import {
  startTestPostgres,
  startTestRabbitMq,
  SUPERUSER,
  type TestPostgres,
  type TestRabbitMq,
} from '@workspace/testing';
import pg from 'pg';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ProvisioningFailedError,
  provisioningUseCases,
  type ProvisioningResult,
} from '../src/application/provisioning.ts';
import { SERVICE_NAME } from '../src/config.ts';
import type { ProvisioningRequest } from '../src/domain/provisioning.ts';
import { brokerOwnerConfirmations } from '../src/infrastructure/broker-owner-confirmations.ts';
import {
  PROVISIONING_SETTING,
  postgresProvisioningStore,
} from '../src/infrastructure/postgres-provisioning-store.ts';
import { postgresSiloDatabases } from '../src/infrastructure/postgres-silo-databases.ts';

// Provisioning end to end (docs/adr/0015): the CLI as a separate process, against real PostgreSQL and
// RabbitMQ, with the access service's production image answering the owner's membership. The
// tenant-data service `silodemo` stands for any service made from the template: it has the
// template's migrations, and its placement consumer and connection factory come from
// @workspace/tenancy, as in the sample.

const REPO_ROOT = path.join(import.meta.dirname, '..', '..', '..');
const SERVICE_DIR = path.join(import.meta.dirname, '..');
const ACCESS_DOCKERFILE = path.join(REPO_ROOT, 'services', 'access', 'Dockerfile');
const ACCESS_IMAGE = `access-service:provisioning-it-${randomBytes(4).toString('hex')}`;
const SILO_SERVICE = 'silodemo';
const SILO_MIGRATIONS = path.join(REPO_ROOT, 'tooling', 'service-template', 'migrations');
const NO_TELEMETRY_EXPORT = {
  OTEL_TRACES_EXPORTER: 'none',
  OTEL_METRICS_EXPORTER: 'none',
  OTEL_LOGS_EXPORTER: 'none',
};
// A fictional user id of the identity provider.
const OWNER = 'f1f1f1f1-0000-4000-8000-0000000000f1';

const logger = createLogger({ name: 'provisioning-it', level: 'silent' });

let network: StartedNetwork | undefined;
let postgres: TestPostgres | undefined;
let rabbitmq: TestRabbitMq | undefined;
let access: StartedTestContainer | undefined;
let tenancyPool: pg.Pool | undefined;
let siloServicePool: pg.Pool | undefined;
let placements: Consumer | undefined;
const accessLogs: string[] = [];

function database(): TestPostgres {
  if (postgres === undefined) throw new Error('PostgreSQL did not start');
  return postgres;
}
function broker(): TestRabbitMq {
  if (rabbitmq === undefined) throw new Error('RabbitMQ did not start');
  return rabbitmq;
}
function tenancy(): pg.Pool {
  if (tenancyPool === undefined) throw new Error('no tenancy pool');
  return tenancyPool;
}
function siloService(): pg.Pool {
  if (siloServicePool === undefined) throw new Error('no silo service pool');
  return siloServicePool;
}

function docker(args: readonly string[]): string {
  const result = spawnSync('docker', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`docker ${args[0] ?? ''} failed:\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout.trim();
}

/** A query as the superuser, to see what the services' roles cannot. */
async function inspect<Row extends pg.QueryResultRow>(
  db: string,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  const client = new pg.Client({ connectionString: database().connectionString(SUPERUSER, db) });
  await client.connect();
  try {
    return (await client.query<Row>(text, values)).rows;
  } finally {
    await client.end();
  }
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function cliEnv(): Record<string, string> {
  return {
    LOG_LEVEL: 'warn',
    DATABASE_URL: database().connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    RABBITMQ_URL: broker().url(SERVICE_NAME),
    ADMIN_DATABASE_URL: database().connectionString(SUPERUSER, 'postgres'),
    SILO_SERVICES: `${SILO_SERVICE}=${SILO_MIGRATIONS}`,
    SILODEMO_MIGRATION_DATABASE_URL: database().connectionString(
      `${SILO_SERVICE}_migrator`,
      SILO_SERVICE,
    ),
    OWNER_CONFIRMATION_TIMEOUT_MS: '30000',
  };
}

interface CliRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `node src/cli.ts tenant create ...` as an operator would, without blocking this process. */
function cli(
  request: ProvisioningRequest,
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<CliRun> {
  const args = ['tenant', 'create', '--slug', request.slug, '--name', request.name];
  args.push('--owner', request.owner, '--placement', request.placement);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['src/cli.ts', ...args], {
      cwd: SERVICE_DIR,
      env: { ...process.env, ...cliEnv(), ...extraEnv },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

function resultOf(run: CliRun): ProvisioningResult {
  if (run.status !== 0) throw new Error(`the CLI failed (${String(run.status)}):\n${run.stderr}`);
  return JSON.parse(run.stdout) as ProvisioningResult;
}

function request(slug: string, placement: 'pool' | 'silo'): ProvisioningRequest {
  return { slug, name: `Tenant ${slug}`, owner: OWNER, placement };
}

async function registry(tenantId: string) {
  const [tenant] = await inspect<{ status: string; placement: string }>(
    SERVICE_NAME,
    'SELECT status, placement FROM tenants WHERE id = $1',
    [tenantId],
  );
  const [saga] = await inspect<{ state: string; completed_steps: string[]; last_error: string }>(
    SERVICE_NAME,
    'SELECT state, completed_steps, last_error FROM provisioning_sagas WHERE tenant_id = $1',
    [tenantId],
  );
  const members = await inspect<{ subject: string }>(
    SERVICE_NAME,
    'SELECT subject FROM memberships WHERE tenant_id = $1',
    [tenantId],
  );
  return { tenant, saga, members: members.map((row) => row.subject) };
}

function ownerRoles(tenantId: string): Promise<{ subject: string; system_role: string }[]> {
  return inspect('access', 'SELECT subject, system_role FROM assignments WHERE tenant_id = $1', [
    tenantId,
  ]);
}

async function databaseExists(name: string): Promise<boolean> {
  const rows = await inspect('postgres', 'SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  return rows.length === 1;
}

beforeAll(async () => {
  docker(['build', '--file', ACCESS_DOCKERFILE, '--tag', ACCESS_IMAGE, '.']);
  network = await new Network().start();
  [postgres, rabbitmq] = await Promise.all([
    startTestPostgres({ extraServices: [SILO_SERVICE], network }),
    startTestRabbitMq({ extraServices: [SILO_SERVICE], network }),
  ]);
  docker([
    'run',
    '--rm',
    '--network',
    network.getName(),
    '--env',
    `MIGRATION_DATABASE_URL=${postgres.networkConnectionString('access_migrator', 'access')}`,
    ...Object.entries(NO_TELEMETRY_EXPORT).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    ACCESS_IMAGE,
    'node',
    'src/migrate.ts',
  ]);
  access = await new GenericContainer(ACCESS_IMAGE)
    .withNetwork(network)
    .withEnvironment({
      DATABASE_URL: postgres.networkConnectionString('access_app', 'access'),
      RABBITMQ_URL: rabbitmq.networkUrl('access'),
      // Fictional; no token reaches the verifier in this test.
      OIDC_ISSUER: 'https://login.example.test/realms/fictional',
      ...NO_TELEMETRY_EXPORT,
    })
    .withExposedPorts(3000)
    .withLogConsumer((stream) => {
      stream.on('data', (line: Buffer | string) => accessLogs.push(line.toString()));
    })
    .withWaitStrategy(Wait.forHttp('/health/ready', 3000).forStatusCode(200))
    .start();

  await runMigrations({
    service: SERVICE_NAME,
    connectionString: postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME),
    directory: path.join(SERVICE_DIR, 'migrations'),
    logger,
  });
  await runMigrations({
    service: SILO_SERVICE,
    connectionString: postgres.connectionString(`${SILO_SERVICE}_migrator`, SILO_SERVICE),
    directory: SILO_MIGRATIONS,
    logger,
  });
  tenancyPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'provisioning-it',
    logger,
  });
  siloServicePool = createPool({
    connectionString: postgres.connectionString(`${SILO_SERVICE}_app`, SILO_SERVICE),
    applicationName: 'provisioning-it-silodemo',
    logger,
  });
  // The tenant-data service listens before any tenant is provisioned, as a deployed one would.
  placements = startConsumer({
    pool: siloServicePool,
    broker: { url: rabbitmq.url(SILO_SERVICE) },
    logger,
    service: SILO_SERVICE,
    name: PLACEMENT_CONSUMER,
    handlers: placementHandlers(),
    retryDelayMs: 500,
  });
  await placements.ready;
});

afterAll(async () => {
  await placements?.stop();
  await siloServicePool?.end();
  await tenancyPool?.end();
  await access?.stop();
  await rabbitmq?.stop();
  await postgres?.stop();
  await network?.stop();
  spawnSync('docker', ['image', 'rm', '--force', ACCESS_IMAGE]);
});

describe('pnpm cli tenant create', () => {
  it('creates an active pool tenant whose owner holds the owner role in the access service', async () => {
    const result = resultOf(await cli(request('harbor-lights', 'pool')));

    expect(result).toMatchObject({ slug: 'harbor-lights', placement: 'pool', outcome: 'created' });
    const { tenant, saga, members } = await registry(result.tenantId);
    expect(tenant).toEqual({ status: 'active', placement: 'pool' });
    expect(saga).toMatchObject({
      state: 'completed',
      completed_steps: ['register', 'databases', 'owner', 'activate'],
    });
    expect(members).toEqual([OWNER]);
    // Access confirmed the owner before the tenant became active.
    expect(await ownerRoles(result.tenantId)).toEqual([{ subject: OWNER, system_role: 'owner' }]);
    // Every event left the outbox, and the tenant-data service learned where the tenant lives.
    expect(await inspect(SERVICE_NAME, 'SELECT id FROM outbox')).toEqual([]);
    expect(
      await eventually(
        () => readPlacement(siloService(), result.tenantId),
        (placement) => placement !== undefined,
      ),
    ).toBe('pool');
  });

  it('returns the tenant as it is when run again, and refuses another request for its slug', async () => {
    const first = resultOf(await cli(request('quiet-harbor', 'pool')));
    const again = resultOf(await cli(request('quiet-harbor', 'pool')));
    expect(again).toEqual({ ...first, outcome: 'existing', databases: [] });

    const other = await cli({ ...request('quiet-harbor', 'pool'), name: 'Another name' });
    expect(other.status).toBe(2);
    expect(other.stderr).toContain(
      'The slug was provisioned with another name, owner or placement.',
    );
    expect(other.stdout).toBe('');
    const rows = await inspect(SERVICE_NAME, 'SELECT id FROM tenants WHERE slug = $1', [
      'quiet-harbor',
    ]);
    expect(rows).toHaveLength(1);
    expect(await ownerRoles(first.tenantId)).toHaveLength(1);
  });

  it("puts a silo tenant's rows in its own database, as the registry records", async () => {
    const result = resultOf(await cli(request('quiet-pine', 'silo')));
    const silo = siloDatabaseName(SILO_SERVICE, result.tenantId);

    expect(result.databases).toEqual([silo]);
    expect((await registry(result.tenantId)).tenant).toEqual({
      status: 'active',
      placement: 'silo',
    });
    // Migrated with the service's own migrations.
    expect(await inspect(silo, "SELECT to_regclass('notes') IS NOT NULL AS migrated")).toEqual([
      { migrated: true },
    ]);
    // The service learns the placement from the event, and its connection factory uses the silo.
    expect(
      await eventually(
        () => readPlacement(siloService(), result.tenantId),
        (placement) => placement !== undefined,
      ),
    ).toBe('silo');
    const pools = tenantPools({
      pool: siloService(),
      service: SILO_SERVICE,
      connectionString: database().connectionString(`${SILO_SERVICE}_app`, SILO_SERVICE),
      logger,
    });
    try {
      const tenantPool = await pools.forTenant(result.tenantId);
      await withTenantTransaction(tenantPool, result.tenantId, (client) =>
        client.query(
          `INSERT INTO notes (tenant_id, id, title, created_at) VALUES ($1, $2, 'Pine log', now())`,
          [result.tenantId, randomUUID()],
        ),
      );
    } finally {
      await pools.end();
    }
    const query = 'SELECT title FROM notes WHERE tenant_id = $1';
    expect(await inspect(silo, query, [result.tenantId])).toEqual([{ title: 'Pine log' }]);
    expect(await inspect(SILO_SERVICE, query, [result.tenantId])).toEqual([]);
  });

  it('refuses to run while another run holds the slug, and writes nothing', async () => {
    const release = await postgresProvisioningStore(tenancy()).lock('busy-harbor');
    try {
      const run = await cli(request('busy-harbor', 'pool'));
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('Another run is provisioning this slug.');
    } finally {
      await release?.();
    }
    expect(
      await inspect(SERVICE_NAME, "SELECT id FROM tenants WHERE slug = 'busy-harbor'"),
    ).toEqual([]);
  });
});

describe('a failure during provisioning', () => {
  let relay: OutboxRelay | undefined;

  afterAll(async () => {
    await relay?.stop();
  });

  it('is compensated everywhere, and a later run retries the same tenant', async () => {
    const slug = 'stormy-cape';
    const confirmations = await brokerOwnerConfirmations({
      url: broker().url(SERVICE_NAME),
      timeoutMs: 30_000,
      logger,
    });
    relay = startOutboxRelay({
      pool: tenancy(),
      service: SERVICE_NAME,
      broker: { url: broker().url(SERVICE_NAME) },
      logger,
      pollIntervalMs: 100,
    });
    const admin = createPool({
      connectionString: database().connectionString(SUPERUSER, 'postgres'),
      applicationName: 'provisioning-it-admin',
      logger,
    });
    let tenantId = '';
    try {
      const failing = provisioningUseCases({
        store: postgresProvisioningStore(tenancy()),
        silos: postgresSiloDatabases({
          admin,
          adminUrl: database().connectionString(SUPERUSER, 'postgres'),
          services: [
            {
              name: SILO_SERVICE,
              migrations: SILO_MIGRATIONS,
              migrationUrl: database().connectionString(`${SILO_SERVICE}_migrator`, SILO_SERVICE),
            },
          ],
          logger,
        }),
        confirmations,
        clock: () => new Date(),
        newId: randomUUID,
        faults: { failAt: 'activate' },
      });
      const error: unknown = await failing
        .provision(request(slug, 'silo'))
        .catch((e: unknown) => e);
      if (!(error instanceof ProvisioningFailedError)) throw new Error('expected a failure');
      tenantId = error.tenantId;
    } finally {
      await confirmations.close();
      await admin.end();
    }

    // Undone in reverse: the owner's membership (and, through the event, the owner role), then the
    // silo database. The tenant is kept, marked failed, and no service learned a placement.
    const { tenant, saga, members } = await registry(tenantId);
    expect(tenant).toEqual({ status: 'failed', placement: 'silo' });
    expect(saga).toMatchObject({ state: 'failed', completed_steps: [] });
    expect(saga?.last_error).toBe('InjectedFailure: Injected failure at step activate.');
    expect(members).toEqual([]);
    expect(await databaseExists(siloDatabaseName(SILO_SERVICE, tenantId))).toBe(false);
    expect(
      await eventually(
        () => ownerRoles(tenantId),
        (roles) => roles.length === 0,
      ),
    ).toEqual([]);
    expect(await readPlacement(siloService(), tenantId)).toBeUndefined();

    const retried = resultOf(await cli(request(slug, 'silo')));
    expect(retried).toMatchObject({ tenantId, outcome: 'retried' });
    expect((await registry(tenantId)).tenant).toEqual({ status: 'active', placement: 'silo' });
    expect(await databaseExists(siloDatabaseName(SILO_SERVICE, tenantId))).toBe(true);
    expect(await ownerRoles(tenantId)).toEqual([{ subject: OWNER, system_role: 'owner' }]);
    const [attempts] = await inspect<{ attempts: number }>(
      SERVICE_NAME,
      'SELECT attempts FROM provisioning_sagas WHERE tenant_id = $1',
      [tenantId],
    );
    expect(attempts).toEqual({ attempts: 2 });
  });
});

describe('the provisioning lookup on tenants', () => {
  it('lets the app role find a tenant by slug only with app.provisioning, and only read it', async () => {
    const tenantId = randomUUID();
    await postgresProvisioningStore(tenancy()).register(
      tenantId,
      request('lookup-cove', 'pool'),
      new Date(),
    );
    const lookup = (settings: Record<string, string>) =>
      withSettingsTransaction(tenancy(), settings, (client) =>
        client.query<{ id: string }>('SELECT id FROM tenants WHERE slug = $1', ['lookup-cove']),
      );
    // Another setting, but not this one: nothing.
    expect((await lookup({ 'app.subject': 'nobody-sub' })).rows).toEqual([]);
    expect((await lookup({ [PROVISIONING_SETTING]: 'on' })).rows).toEqual([{ id: tenantId }]);
    const changed = await withSettingsTransaction(
      tenancy(),
      { [PROVISIONING_SETTING]: 'on' },
      (client) => client.query("UPDATE tenants SET name = 'Renamed' WHERE slug = 'lookup-cove'"),
    );
    expect(changed.rowCount).toBe(0);
    const removed = await withSettingsTransaction(
      tenancy(),
      { [PROVISIONING_SETTING]: 'on' },
      (client) => client.query('DELETE FROM tenants WHERE id = $1', [tenantId]),
    );
    expect(removed.rowCount).toBe(0);
    expect(
      await inspect(SERVICE_NAME, 'SELECT name FROM tenants WHERE id = $1', [tenantId]),
    ).toEqual([{ name: 'Tenant lookup-cove' }]);
  });
});

describe('the CLI on what provisioning did not create or cannot finish', () => {
  it('refuses a slug taken by a tenant that existed before provisioning, and changes nothing', async () => {
    const tenantId = randomUUID();
    await withTenantTransaction(tenancy(), tenantId, (client) =>
      client.query(
        "INSERT INTO tenants (id, slug, name, placement) VALUES ($1, 'old-harbor', 'Old Harbor', 'pool')",
        [tenantId],
      ),
    );
    const run = await cli(request('old-harbor', 'pool'));
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('The slug is taken by another tenant.');
    expect(
      await inspect(SERVICE_NAME, 'SELECT tenant_id FROM provisioning_sagas WHERE tenant_id = $1', [
        tenantId,
      ]),
    ).toEqual([]);
    expect((await registry(tenantId)).tenant).toEqual({ status: 'active', placement: 'pool' });
  });

  /** Runs `work` with a directory of these migration files, each a name and its SQL. */
  async function withMigrations(
    files: Readonly<Record<string, string>>,
    work: (directory: string) => Promise<void>,
  ): Promise<void> {
    const directory = mkdtempSync(path.join(tmpdir(), 'broken-migrations-'));
    try {
      for (const [name, sql] of Object.entries(files)) {
        writeFileSync(path.join(directory, name), sql);
      }
      await work(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  async function tenantIdOf(slug: string): Promise<string> {
    const [row] = await inspect<{ id: string }>(
      SERVICE_NAME,
      'SELECT id FROM tenants WHERE slug = $1',
      [slug],
    );
    if (row === undefined) throw new Error('the tenant was not registered');
    return row.id;
  }

  // Failed once in CI-like load with the tenant still `provisioning`, and in none of 290 repeated runs
  // (docs/stage-log.md, Stage 66). That state means that the undo failed too or could not start, which
  // the CLI now says; the checks of the state show what it wrote, so a failure names its error.
  it('exits with 1 after a failing silo migration, with the half-migrated database dropped', async () => {
    await withMigrations({ '1766000000000_broken.sql': 'CREATE TABLE (;\n' }, async (broken) => {
      const run = await cli(request('broken-reef', 'silo'), {
        SILO_SERVICES: `${SILO_SERVICE}=${broken}`,
      });
      const output = `the CLI wrote:\n${run.stderr}`;
      expect(run.status, output).toBe(1);
      expect(run.stderr).toContain('Provisioning failed and was rolled back');
      expect(run.stdout).toBe('');
      const tenantId = await tenantIdOf('broken-reef');
      const { tenant, saga, members } = await registry(tenantId);
      expect(tenant, output).toEqual({ status: 'failed', placement: 'silo' });
      expect(saga, output).toMatchObject({ state: 'failed', completed_steps: [] });
      expect(members).toEqual([]);
      expect(await databaseExists(siloDatabaseName(SILO_SERVICE, tenantId)), output).toBe(false);
    });
  });

  it('says that the rollback failed too, and why, and finishes it when run again', async () => {
    // The first migration commits and makes its database a template, which PostgreSQL refuses to drop;
    // the second one fails. So the undo fails for certain.
    const files = {
      '1766000000000_template.sql': `DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I IS_TEMPLATE true', current_database());
END $$;
`,
      '1766000000001_broken.sql': 'CREATE TABLE (;\n',
    };
    await withMigrations(files, async (broken) => {
      const run = await cli(request('stuck-reef', 'silo'), {
        SILO_SERVICES: `${SILO_SERVICE}=${broken}`,
      });
      const output = `the CLI wrote:\n${run.stderr}`;
      expect(run.status, output).toBe(1);
      expect(run.stderr).toContain('Provisioning failed and could not be rolled back');
      expect(run.stderr).not.toContain('was rolled back');
      expect(run.stderr).toContain('cannot drop a template database');
    });
    const tenantId = await tenantIdOf('stuck-reef');
    const silo = siloDatabaseName(SILO_SERVICE, tenantId);
    const stuck = await registry(tenantId);
    expect(stuck.tenant).toEqual({ status: 'provisioning', placement: 'silo' });
    expect(stuck.saga).toMatchObject({ state: 'compensating' });
    expect(await databaseExists(silo)).toBe(true);

    await inspect('postgres', `ALTER DATABASE ${pg.escapeIdentifier(silo)} IS_TEMPLATE false`);
    const retried = resultOf(await cli(request('stuck-reef', 'silo')));
    expect(retried).toMatchObject({ tenantId, outcome: 'retried' });
    expect((await registry(tenantId)).tenant).toEqual({ status: 'active', placement: 'silo' });
    // Dropped and made again from the service's own migrations.
    expect(await inspect(silo, "SELECT to_regclass('notes') IS NOT NULL AS migrated")).toEqual([
      { migrated: true },
    ]);
  });

  it('refuses a silo tenant when no tenant-data service is configured, before writing anything', async () => {
    const run = await cli(request('lonely-silo', 'silo'), { SILO_SERVICES: '' });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('A silo tenant needs ADMIN_DATABASE_URL');
    expect(
      await inspect(SERVICE_NAME, "SELECT id FROM tenants WHERE slug = 'lonely-silo'"),
    ).toEqual([]);
  });
});

describe('the PostgreSQL provisioning store', () => {
  const provisionedEvents = (tenantId: string) =>
    inspect(
      SERVICE_NAME,
      "SELECT id FROM outbox WHERE tenant_id = $1 AND type = 'tenancy.tenant.provisioned.v1'",
      [tenantId],
    );

  it('activates once: a second activation adds no event, and failing an active tenant changes nothing', async () => {
    const store = postgresProvisioningStore(tenancy());
    const tenantId = randomUUID();
    await store.register(tenantId, request('steady-dune', 'pool'), new Date());
    await store.activate(tenantId, 'pool', 'store-it', new Date());
    await store.activate(tenantId, 'pool', 'store-it', new Date());
    expect(await provisionedEvents(tenantId)).toHaveLength(1);

    await store.fail(tenantId, 'too late', new Date());
    expect(await store.beginCompensation(tenantId, new Date())).toBe(false);
    const { tenant, saga } = await registry(tenantId);
    expect(tenant).toMatchObject({ status: 'active' });
    expect(saga).toMatchObject({
      state: 'completed',
      completed_steps: ['register', 'activate'],
      last_error: null,
    });
  });

  it('refuses to activate a tenant whose saga is compensating, even while it is still provisioning', async () => {
    const store = postgresProvisioningStore(tenancy());
    const tenantId = randomUUID();
    await store.register(tenantId, request('halfway-ridge', 'pool'), new Date());
    expect(await store.beginCompensation(tenantId, new Date())).toBe(true);
    await expect(store.activate(tenantId, 'pool', 'store-it', new Date())).rejects.toThrow(
      'The provisioning saga is not running.',
    );
    expect(await provisionedEvents(tenantId)).toEqual([]);
    const { tenant, saga } = await registry(tenantId);
    expect(tenant).toMatchObject({ status: 'provisioning' });
    expect(saga).toMatchObject({ state: 'compensating' });
  });

  it('refuses to activate a tenant whose compensation began while the activation waited for its lock', async () => {
    const store = postgresProvisioningStore(tenancy());
    const tenantId = randomUUID();
    await store.register(tenantId, request('waiting-cove', 'pool'), new Date());
    let activation: Promise<void> | undefined;
    // Holds the tenant's row lock and marks the saga compensating, as beginCompensation does,
    // while an activation from another connection waits for that lock.
    await withTenantTransaction(tenancy(), tenantId, async (client) => {
      await client.query('SELECT status FROM tenants WHERE id = $1 FOR UPDATE', [tenantId]);
      await client.query(
        "UPDATE provisioning_sagas SET state = 'compensating' WHERE tenant_id = $1",
        [tenantId],
      );
      activation = store.activate(tenantId, 'pool', 'store-it', new Date());
      activation.catch(() => undefined);
      const waiting = await eventually(
        () =>
          inspect<{ waiting: number }>(
            SERVICE_NAME,
            "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = $1",
            [SERVICE_NAME],
          ),
        (rows) => (rows[0]?.waiting ?? 0) > 0,
      );
      expect(waiting[0]?.waiting, 'the activation waited').toBeGreaterThan(0);
    });
    await expect(activation).rejects.toThrow('The provisioning saga is not running.');
    expect(await provisionedEvents(tenantId)).toEqual([]);
    const { tenant, saga } = await registry(tenantId);
    expect(tenant).toMatchObject({ status: 'provisioning' });
    expect(saga).toMatchObject({ state: 'compensating' });
  });

  it('starts only a failed tenant again, and refuses to compensate a tenant that does not exist', async () => {
    const store = postgresProvisioningStore(tenancy());
    const tenantId = randomUUID();
    await store.register(tenantId, request('lasting-fern', 'pool'), new Date());
    await store.activate(tenantId, 'pool', 'store-it', new Date());
    await expect(store.restart(tenantId, new Date())).rejects.toThrow(
      'Only a failed tenant can be provisioned again.',
    );
    expect((await registry(tenantId)).tenant).toMatchObject({ status: 'active' });
    await expect(store.beginCompensation(randomUUID(), new Date())).rejects.toThrow(
      'The tenant does not exist.',
    );
  });

  it('refuses to activate a failed tenant, and keeps no connection string in its last error', async () => {
    const store = postgresProvisioningStore(tenancy());
    const tenantId = randomUUID();
    await store.register(tenantId, request('fallen-mesa', 'pool'), new Date());
    expect(await store.beginCompensation(tenantId, new Date())).toBe(true);
    expect((await registry(tenantId)).saga).toMatchObject({ state: 'compensating' });
    await store.fail(
      tenantId,
      'Error: connect to postgresql://silodemo_migrator:placeholder-secret@db.example.test/silodemo failed',
      new Date(),
    );
    await expect(store.activate(tenantId, 'pool', 'store-it', new Date())).rejects.toThrow(
      'The tenant is not being provisioned.',
    );
    expect(await provisionedEvents(tenantId)).toEqual([]);
    const { tenant, saga } = await registry(tenantId);
    expect(tenant).toMatchObject({ status: 'failed' });
    expect(saga?.last_error).toContain('Error: connect to');
    expect(saga?.last_error).not.toContain('placeholder-secret');
  });
});
