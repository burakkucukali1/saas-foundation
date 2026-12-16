import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLogger, type Logger } from '@workspace/logger';
import { startTestPostgres, SUPERUSER, type TestPostgres } from '@workspace/testing';
import { RYUK_IMAGE } from '../../testing/src/postgres.ts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createPool,
  createSiloDatabase,
  databaseReadiness,
  dropSiloDatabase,
  listSiloDatabases,
  MigrationRoleError,
  rowSecurityHoldsAtStartup,
  rowSecurityProblems,
  rowSecurityReadiness,
  runMigrations,
  siloDatabaseName,
  TransactionRolledBackError,
  withDatabase,
  withTenantTransaction,
  withTransaction,
} from '../src/index.ts';

// Real PostgreSQL in a throwaway container, provisioned by the same script as the local stack.
// Every describe block uses its own service database, so the blocks do not depend on each other.

const VALID = path.join(import.meta.dirname, 'migrations', 'valid');
const BROKEN = path.join(import.meta.dirname, 'migrations', 'broken');
const TENANT_SCOPED = path.join(import.meta.dirname, 'migrations', 'tenant');

const logger: Logger = createLogger({ name: 'db-test', level: 'silent' });

let postgres: TestPostgres | undefined;

function database(): TestPostgres {
  if (postgres === undefined) throw new Error('PostgreSQL did not start');
  return postgres;
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: ['extra', 'rls', 'backfill', 'silo'] });
});

it('starts the clean-up sidecar from the digest-pinned image', () => {
  expect(process.env['RYUK_CONTAINER_IMAGE']).toBe(RYUK_IMAGE);
});

afterAll(async () => {
  await postgres?.stop();
});

async function query<Row extends pg.QueryResultRow>(
  role: string,
  db: string,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  const client = new pg.Client({ connectionString: database().connectionString(role, db) });
  await client.connect();
  try {
    return (await client.query<Row>(text, values)).rows;
  } finally {
    await client.end();
  }
}

async function relationExists(db: string, name: string): Promise<boolean> {
  const rows = await query<{ found: boolean }>(
    SUPERUSER,
    db,
    'SELECT to_regclass($1) IS NOT NULL AS found',
    [name],
  );
  return rows[0]?.found ?? false;
}

async function history(db: string): Promise<string[]> {
  const rows = await query<{ name: string }>(
    SUPERUSER,
    db,
    'SELECT name FROM migrations.pgmigrations ORDER BY id',
  );
  return rows.map((row) => row.name);
}

function migrate(role: string, db: string, directory = VALID, service = db): Promise<string[]> {
  return runMigrations({
    service,
    connectionString: database().connectionString(role, db),
    directory,
    logger,
  });
}

/** What a refused run must leave unchanged: the schema objects and the migration history. */
async function snapshot(db: string): Promise<unknown> {
  return query(
    SUPERUSER,
    db,
    `SELECT (SELECT array_agg(c.oid::regclass::text ORDER BY 1) FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname IN ('public', 'migrations')) AS relations,
            (SELECT count(*) FROM pg_namespace WHERE nspname = 'migrations') AS schemas`,
  );
}

describe('runMigrations: who may run them (database access)', () => {
  it.each([
    [SUPERUSER, 'access', 'the superuser'],
    ['access_app', 'access', 'the app role'],
    ['entitlement_migrator', 'entitlement', "another service's migrator"],
  ])('refuses to run as %s (database %s, %s) and changes nothing', async (role, db) => {
    const before = await snapshot(db);
    const attempt = migrate(role, db, VALID, 'access');
    await expect(attempt).rejects.toThrow(MigrationRoleError);
    await expect(attempt).rejects.toThrow(
      `Migrations must run as access_migrator, but the connection is ${role} (current role ${role}).`,
    );
    expect(await snapshot(db)).toEqual(before);
  });

  it('refuses the migrator in another database', async () => {
    // A database the migrator may connect to (CONNECT is granted to PUBLIC by default).
    await query(SUPERUSER, SUPERUSER, 'CREATE DATABASE scratch');
    try {
      const before = await snapshot('scratch');
      await expect(migrate('access_migrator', 'scratch', VALID, 'access')).rejects.toThrow(
        'Migrations of access must run in the database access or one of its silo databases, not scratch.',
      );
      expect(await snapshot('scratch')).toEqual(before);
    } finally {
      await query(SUPERUSER, SUPERUSER, 'DROP DATABASE scratch WITH (FORCE)');
    }
  });

  it('refuses the migrator role when it has been made a superuser', async () => {
    const before = await snapshot('access');
    await query(SUPERUSER, SUPERUSER, 'ALTER ROLE access_migrator SUPERUSER');
    try {
      await expect(migrate('access_migrator', 'access')).rejects.toThrow(
        'Migrations must not run as a superuser (access_migrator).',
      );
    } finally {
      await query(SUPERUSER, SUPERUSER, 'ALTER ROLE access_migrator NOSUPERUSER');
    }
    expect(await snapshot('access')).toEqual(before);
  });

  it('refuses a superuser login that switches to the migrator role with options=-c role=...', async () => {
    const connectionString = `${database().connectionString(SUPERUSER, 'access')}?options=${encodeURIComponent('-c role=access_migrator')}`;
    // The bypass is real: such a session's current role is the migrator.
    const client = new pg.Client({ connectionString });
    await client.connect();
    try {
      const { rows } = await client.query<{ role: string }>('SELECT current_user AS role');
      expect(rows).toEqual([{ role: 'access_migrator' }]);
    } finally {
      await client.end();
    }

    const before = await snapshot('access');
    await expect(
      runMigrations({ service: 'access', connectionString, directory: VALID, logger }),
    ).rejects.toThrow(
      'Migrations must run as access_migrator, but the connection is postgres (current role access_migrator).',
    );
    expect(await snapshot('access')).toEqual(before);
  });
});

describe('runMigrations as the migrator (database tenancy)', () => {
  let firstRun: string[];
  let secondRun: string[];

  beforeAll(async () => {
    // Settings in the connection string must not weaken the migration's timeouts or search_path.
    firstRun = await runMigrations({
      service: 'tenancy',
      connectionString: `${database().connectionString('tenancy_migrator', 'tenancy')}?options=${encodeURIComponent('-c lock_timeout=0 -c statement_timeout=0 -c search_path=pg_catalog -c standard_conforming_strings=off')}`,
      directory: VALID,
      logger,
    });
    secondRun = await migrate('tenancy_migrator', 'tenancy');
  });

  it('applies pending SQL migrations in order, records them, and then finds nothing to do', async () => {
    const expected = [
      '1765800000000_create-projects',
      '1765800000001_add-project-status',
      '1765800000002_record-settings',
    ];
    expect(firstRun).toEqual(expected);
    expect(secondRun).toEqual([]);
    expect(await history('tenancy')).toEqual(expected);
  });

  it('runs migrations with the pinned timeouts and search_path, whatever the connection string says', async () => {
    expect(await query(SUPERUSER, 'tenancy', 'SELECT * FROM migration_settings')).toEqual([
      {
        lock_timeout: '5s',
        statement_timeout: '15min',
        search_path: 'public',
        standard_conforming_strings: 'on',
      },
    ]);
  });

  it('leaves the tables owned by the migrator', async () => {
    const owner = await query<{ owner: string }>(
      SUPERUSER,
      'tenancy',
      "SELECT tableowner AS owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'projects'",
    );
    expect(owner).toEqual([{ owner: 'tenancy_migrator' }]);
  });

  it('lets the app role read and write rows but not change the schema', async () => {
    const app = (text: string, values: unknown[] = []) =>
      query<{ status: string }>('tenancy_app', 'tenancy', text, values);
    expect(
      await app('INSERT INTO projects (name) VALUES ($1) RETURNING status', ['Atlas']),
    ).toEqual([{ status: 'active' }]);
    expect(
      await app('UPDATE projects SET status = $1 WHERE name = $2 RETURNING status', [
        'archived',
        'Atlas',
      ]),
    ).toEqual([{ status: 'archived' }]);
    expect(await app('SELECT status FROM projects WHERE name = $1', ['Atlas'])).toEqual([
      { status: 'archived' },
    ]);
    expect(await app('DELETE FROM projects WHERE name = $1 RETURNING status', ['Atlas'])).toEqual([
      { status: 'archived' },
    ]);

    await expect(app('DROP TABLE projects')).rejects.toThrow('must be owner');
    await expect(app('ALTER TABLE projects ADD COLUMN extra int')).rejects.toThrow('must be owner');
  });

  it('keeps the migration history out of reach of the app role', async () => {
    await expect(
      query('tenancy_app', 'tenancy', 'DELETE FROM migrations.pgmigrations'),
    ).rejects.toThrow('permission denied for schema migrations');
    expect(await history('tenancy')).toHaveLength(3);
  });
});

describe('runMigrations when a migration fails (database audit)', () => {
  let failure: unknown;

  beforeAll(async () => {
    failure = await migrate('audit_migrator', 'audit', BROKEN).catch((error: unknown) => error);
  });

  it('reports the SQL error', () => {
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toMatch(/syntax error/);
  });

  it('keeps the migrations before the failed one and rolls back only the failed one', async () => {
    expect(await relationExists('audit', 'widgets')).toBe(true);
    expect(await relationExists('audit', 'gadgets')).toBe(false);
    expect(await history('audit')).toEqual(['1765800000000_create-widgets']);
  });

  it('retries only the failed migration on the next run', async () => {
    await expect(migrate('audit_migrator', 'audit', BROKEN)).rejects.toThrow(/syntax error/);
    expect(await history('audit')).toEqual(['1765800000000_create-widgets']);
  });
});

describe('runMigrations with a migration older than the applied ones (database entitlement)', () => {
  let directory: string;

  beforeAll(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'migrations-order-'));
  });

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('refuses to apply it out of order', async () => {
    writeFileSync(path.join(directory, '1765800000005_create-a.sql'), 'CREATE TABLE a (id int);\n');
    expect(await migrate('entitlement_migrator', 'entitlement', directory)).toEqual([
      '1765800000005_create-a',
    ]);
    writeFileSync(path.join(directory, '1765800000003_create-b.sql'), 'CREATE TABLE b (id int);\n');
    await expect(migrate('entitlement_migrator', 'entitlement', directory)).rejects.toThrow(
      /preceding already run migration/,
    );
    expect(await relationExists('entitlement', 'b')).toBe(false);
  });
});

describe('createPool and withTransaction (database notification)', () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    await migrate('notification_migrator', 'notification');
    pool = createPool({
      connectionString: database().connectionString('notification_app', 'notification'),
      applicationName: 'db-test',
      logger,
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it('connects as the app role with its timeouts and the application name', async () => {
    const { rows } = await pool.query<{ role: string; timeout: string; app: string }>(
      "SELECT current_user AS role, current_setting('statement_timeout') AS timeout, current_setting('application_name') AS app",
    );
    expect(rows[0]).toEqual({ role: 'notification_app', timeout: '30s', app: 'db-test' });
  });

  it('commits when the work succeeds', async () => {
    const result = await withTransaction(pool, async (client) => {
      await client.query('INSERT INTO projects (name) VALUES ($1)', ['Committed']);
      return 'done';
    });
    expect(result).toBe('done');
    const { rows } = await pool.query('SELECT 1 FROM projects WHERE name = $1', ['Committed']);
    expect(rows).toHaveLength(1);
  });

  it('fails, and keeps nothing, when the work swallowed the error of a statement', async () => {
    await expect(
      withTransaction(pool, async (client) => {
        await client.query('INSERT INTO projects (name) VALUES ($1)', ['Swallowed']);
        await client.query('SELECT 1 / 0').catch(() => undefined);
        return 'looks fine';
      }),
    ).rejects.toThrow(TransactionRolledBackError);
    const { rows } = await pool.query('SELECT 1 FROM projects WHERE name = $1', ['Swallowed']);
    expect(rows).toHaveLength(0);
  });

  it('rolls back when the work throws, and rethrows the error', async () => {
    const error = new Error('business rule violated');
    await expect(
      withTransaction(pool, async (client) => {
        await client.query('INSERT INTO projects (name) VALUES ($1)', ['RolledBack']);
        throw error;
      }),
    ).rejects.toBe(error);
    const { rows } = await pool.query('SELECT 1 FROM projects WHERE name = $1', ['RolledBack']);
    expect(rows).toHaveLength(0);
  });

  it('discards a connection whose ROLLBACK fails and reports both errors', async () => {
    let pid: number | undefined;
    const failure: unknown = await withTransaction(pool, async (client) => {
      const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      pid = rows[0]?.pid;
      await client.query('SELECT pg_terminate_backend(pg_backend_pid())');
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure).toMatchObject({ message: 'transaction failed and its ROLLBACK failed' });
    expect(failure).toHaveProperty('errors.length', 2);
    // The pool hands out a new connection, not the dead one.
    const { rows } = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    expect(rows[0]?.pid).toBeDefined();
    expect(rows[0]?.pid).not.toBe(pid);
  });

  it('treats a value as a parameter, never as SQL', async () => {
    const hostile = "x'); DROP TABLE projects; --";
    await pool.query('INSERT INTO projects (name) VALUES ($1)', [hostile]);
    const { rows } = await pool.query<{ name: string }>(
      'SELECT name FROM projects WHERE name = $1',
      [hostile],
    );
    expect(rows[0]?.name).toBe(hostile);
    expect(await relationExists('notification', 'projects')).toBe(true);
  });

  it('logs, and survives, an idle connection that the server terminates', async () => {
    const lines: string[] = [];
    const idleLogger = createLogger({
      name: 'db-test-idle',
      destination: { write: (line: string) => lines.push(line) },
    });
    const idlePool = createPool({
      connectionString: database().connectionString('notification_app', 'notification'),
      applicationName: 'db-test-idle',
      logger: idleLogger,
    });
    try {
      await idlePool.query('SELECT 1');
      await query(
        SUPERUSER,
        'notification',
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'db-test-idle'",
      );
      await vi.waitFor(() => {
        expect(lines.join('')).toContain('idle database connection failed');
      });
      await expect(idlePool.query('SELECT 1')).resolves.toBeDefined();
    } finally {
      await idlePool.end();
    }
  });

  it('reports readiness while the database answers', async () => {
    await expect(databaseReadiness(pool)()).resolves.toBeUndefined();
  });

  it('reports not ready when the database cannot be reached', async () => {
    const unreachable = createPool({
      connectionString: database()
        .connectionString('notification_app', 'notification')
        .replace(`:${String(database().port)}/`, ':1/'),
      applicationName: 'db-test',
      logger,
    });
    try {
      await expect(databaseReadiness(unreachable)()).rejects.toMatchObject({
        code: 'ECONNREFUSED',
      });
    } finally {
      await unreachable.end();
    }
  });
});

describe('an extra service provisioned for tests (database extra)', () => {
  it('gets the same migrator and app roles as the services of infra/', async () => {
    expect(await migrate('extra_migrator', 'extra')).toHaveLength(3);
    const owner = await query<{ owner: string }>(
      SUPERUSER,
      'extra',
      "SELECT tableowner AS owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'projects'",
    );
    expect(owner).toEqual([{ owner: 'extra_migrator' }]);
    await expect(
      query('extra_app', 'extra', 'INSERT INTO projects (name) VALUES ($1)', ['Atlas']),
    ).resolves.toEqual([]);
    await expect(query('extra_app', 'extra', 'DROP TABLE projects')).rejects.toThrow(
      'must be owner',
    );
  });
});

// Tenant isolation (docs/adr/0010). Fictional tenant ids; the policy is the one every service uses.
const TENANT_A = '0a0a0a0a-0000-4000-8000-00000000000a';
const TENANT_B = '0b0b0b0b-0000-4000-8000-00000000000b';

interface ItemRow {
  readonly tenant_id: string;
  readonly label: string;
}

describe('row-level security with withTenantTransaction (database rls)', () => {
  let pool: pg.Pool;

  /** All rows of items, read by a query that deliberately has no tenant filter. */
  function allItems(client: Pick<pg.Pool, 'query'>): Promise<ItemRow[]> {
    return client
      .query<ItemRow>('SELECT tenant_id, label FROM items ORDER BY label')
      .then((result) => result.rows);
  }

  function insert(tenantId: string, label: string): Promise<void> {
    return withTenantTransaction(pool, tenantId, async (client) => {
      await client.query('INSERT INTO items (tenant_id, label) VALUES ($1, $2)', [tenantId, label]);
    });
  }

  beforeAll(async () => {
    await migrate('rls_migrator', 'rls', TENANT_SCOPED);
    // One connection: every transaction below reuses it, as a busy pool would.
    pool = createPool({
      connectionString: database().connectionString('rls_app', 'rls'),
      applicationName: 'db-test-rls',
      logger,
      max: 1,
    });
    await insert(TENANT_A, 'a-first');
    await insert(TENANT_A, 'a-second');
    await insert(TENANT_B, 'b-first');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('runs as a runtime role that is neither the table owner nor BYPASSRLS, nor a superuser', async () => {
    const { rows } = await pool.query<{
      role: string;
      superuser: boolean;
      bypassrls: boolean;
      owner: string;
    }>(
      `SELECT current_user AS role, r.rolsuper AS superuser, r.rolbypassrls AS bypassrls,
              t.tableowner AS owner
         FROM pg_roles r, pg_tables t
        WHERE r.rolname = current_user AND t.schemaname = 'public' AND t.tablename = 'items'`,
    );
    expect(rows).toEqual([
      { role: 'rls_app', superuser: false, bypassrls: false, owner: 'rls_migrator' },
    ]);
    expect(await rowSecurityProblems(pool)).toEqual([]);
    await expect(rowSecurityReadiness(pool)()).resolves.toBeUndefined();
  });

  it('returns only the current tenant rows to a query without a tenant filter', async () => {
    const a = await withTenantTransaction(pool, TENANT_A, (client) => allItems(client));
    expect(a).toEqual([
      { tenant_id: TENANT_A, label: 'a-first' },
      { tenant_id: TENANT_A, label: 'a-second' },
    ]);
    const b = await withTenantTransaction(pool, TENANT_B, (client) => allItems(client));
    expect(b).toEqual([{ tenant_id: TENANT_B, label: 'b-first' }]);
    // The rows of both tenants are there: the superuser (not subject to RLS) sees all three.
    expect(await query(SUPERUSER, 'rls', 'SELECT count(*)::int AS n FROM items')).toEqual([
      { n: 3 },
    ]);
  });

  it('returns zero rows without a tenant context, and refuses writes', async () => {
    expect(await allItems(pool)).toEqual([]);
    await expect(
      pool.query('INSERT INTO items (tenant_id, label) VALUES ($1, $2)', [TENANT_A, 'no-context']),
    ).rejects.toThrow(/row-level security policy/);
    const updated = await pool.query("UPDATE items SET label = 'changed'");
    const deleted = await pool.query('DELETE FROM items');
    expect([updated.rowCount, deleted.rowCount]).toEqual([0, 0]);
  });

  it('returns zero rows to a new session that never had a tenant setting', async () => {
    const rows = await query<ItemRow>('rls_app', 'rls', 'SELECT tenant_id, label FROM items');
    expect(rows).toEqual([]);
  });

  it('refuses to write a row for another tenant, or to move a row to another tenant', async () => {
    await expect(
      withTenantTransaction(pool, TENANT_A, (client) =>
        client.query('INSERT INTO items (tenant_id, label) VALUES ($1, $2)', [TENANT_B, 'sneaky']),
      ),
    ).rejects.toThrow(/row-level security policy/);
    await expect(
      withTenantTransaction(pool, TENANT_A, (client) =>
        client.query('UPDATE items SET tenant_id = $1', [TENANT_B]),
      ),
    ).rejects.toThrow(/row-level security policy/);
    const deleted = await withTenantTransaction(pool, TENANT_A, (client) =>
      client.query('DELETE FROM items WHERE tenant_id = $1', [TENANT_B]),
    );
    expect(deleted.rowCount).toBe(0);
  });

  it('leaks nothing between tenants on one pooled connection, after commit and after rollback', async () => {
    class RolledBack extends Error {
      readonly items: ItemRow[];
      constructor(items: ItemRow[]) {
        super('rolled back on purpose');
        this.items = items;
      }
    }
    const pids = new Set<number>();
    for (const [index, tenantId] of [TENANT_A, TENANT_B, TENANT_A, TENANT_B].entries()) {
      const rollBack = index % 2 === 1;
      const seen = await withTenantTransaction(pool, tenantId, async (client) => {
        const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        pids.add(rows[0]?.pid ?? -1);
        const items = await allItems(client);
        if (rollBack) throw new RolledBack(items);
        return items;
      }).catch((error: unknown) => {
        if (error instanceof RolledBack) return error.items;
        throw error;
      });
      expect(seen.length).toBeGreaterThan(0);
      expect(new Set(seen.map((item) => item.tenant_id))).toEqual(new Set([tenantId]));
      // Between transactions the connection carries no tenant: the setting ended with them.
      const { rows } = await pool.query<{ tenant: string | null }>(
        "SELECT current_setting('app.tenant_id', true) AS tenant",
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.tenant ?? '').toBe('');
      expect(await allItems(pool)).toEqual([]);
    }
    expect(pids.size).toBe(1);
  });

  it('reports what would let a role read past row-level security', async () => {
    const migrator = createPool({
      connectionString: database().connectionString('rls_migrator', 'rls'),
      applicationName: 'db-test-rls',
      logger,
    });
    const superuser = createPool({
      connectionString: database().connectionString(SUPERUSER, 'rls'),
      applicationName: 'db-test-rls',
      logger,
    });
    try {
      expect(await rowSecurityProblems(migrator)).toEqual([
        'rls_migrator owns items',
        'rls_migrator may TRUNCATE items, which ignores row-level security',
        'rls_migrator owns migrations.pgmigrations',
        'rls_migrator may TRUNCATE migrations.pgmigrations, which ignores row-level security',
        'table migrations.pgmigrations has no row-level security',
      ]);
      expect(await rowSecurityProblems(superuser)).toEqual(
        expect.arrayContaining([
          'postgres is a superuser',
          'postgres has BYPASSRLS',
          'postgres owns items',
        ]),
      );

      // Tables without ENABLE or FORCE, a materialized view, and a table in another schema the app
      // can reach.
      await migrator.query('CREATE TABLE loose (id int)');
      await migrator.query('CREATE TABLE half (id int)');
      await migrator.query('ALTER TABLE half ENABLE ROW LEVEL SECURITY');
      await migrator.query('CREATE MATERIALIZED VIEW snapshot AS SELECT tenant_id FROM items');
      await migrator.query('CREATE SCHEMA side');
      await migrator.query('CREATE TABLE side.extra (id int)');
      await migrator.query('GRANT USAGE ON SCHEMA side TO rls_app');
      await migrator.query('GRANT SELECT ON side.extra TO rls_app');
      // No privileges at all: the app might still reach it through a view or a function.
      await migrator.query('CREATE TABLE side.hidden (id int)');
      const tables = [
        'table half does not FORCE row-level security',
        'table loose has no row-level security',
        'table side.extra has no row-level security',
        'table side.hidden has no row-level security',
        'materialized view snapshot cannot have row-level security',
      ];
      expect(await rowSecurityProblems(pool)).toEqual(expect.arrayContaining(tables));
      expect(await rowSecurityProblems(pool)).toHaveLength(tables.length);
      await expect(rowSecurityReadiness(pool)()).rejects.toThrow(
        /^Row-level security does not hold: .*table loose has no row-level security/,
      );

      // Roles: owning through a membership, and a BYPASSRLS role the app could switch to.
      await query(SUPERUSER, 'rls', 'DROP MATERIALIZED VIEW snapshot');
      await query(SUPERUSER, 'rls', 'DROP SCHEMA side CASCADE');
      await query(SUPERUSER, 'rls', 'DROP TABLE loose, half');
      await query(SUPERUSER, 'rls', 'GRANT TRUNCATE ON items TO rls_app');
      expect(await rowSecurityProblems(pool)).toEqual([
        'rls_app may TRUNCATE items, which ignores row-level security',
      ]);
      await query(SUPERUSER, 'rls', 'REVOKE TRUNCATE ON items FROM rls_app');
      await query(SUPERUSER, 'rls', 'GRANT rls_migrator TO rls_app');
      expect(await rowSecurityProblems(pool)).toContain('rls_app owns items');
      await query(SUPERUSER, 'rls', 'REVOKE rls_migrator FROM rls_app');
      await query(SUPERUSER, 'rls', 'CREATE ROLE rls_bypass NOLOGIN BYPASSRLS');
      await query(SUPERUSER, 'rls', 'GRANT rls_bypass TO rls_app');
      expect(await rowSecurityProblems(pool)).toEqual([
        'rls_app is a member of rls_bypass, which has BYPASSRLS',
      ]);
    } finally {
      await query(SUPERUSER, 'rls', 'DROP MATERIALIZED VIEW IF EXISTS snapshot');
      await query(SUPERUSER, 'rls', 'DROP SCHEMA IF EXISTS side CASCADE');
      await query(SUPERUSER, 'rls', 'DROP TABLE IF EXISTS loose, half');
      await query(SUPERUSER, 'rls', 'REVOKE rls_migrator FROM rls_app');
      await query(SUPERUSER, 'rls', 'REVOKE TRUNCATE ON items FROM rls_app');
      await query(SUPERUSER, 'rls', 'DROP ROLE IF EXISTS rls_bypass');
      await migrator.end();
      await superuser.end();
    }
    expect(await rowSecurityProblems(pool)).toEqual([]);
  });

  it('refuses to start when row-level security does not hold, and leaves an unreachable database to readiness', async () => {
    const lines: string[] = [];
    const startLogger = createLogger({
      name: 'db-test-start',
      destination: { write: (line: string) => lines.push(line) },
    });
    expect(await rowSecurityHoldsAtStartup(pool, startLogger)).toBe(true);
    const migrator = createPool({
      connectionString: database().connectionString('rls_migrator', 'rls'),
      applicationName: 'db-test-rls',
      logger,
    });
    try {
      expect(await rowSecurityHoldsAtStartup(migrator, startLogger)).toBe(false);
      expect(lines.join('')).toContain('rls_migrator owns items');
    } finally {
      await migrator.end();
    }
    const unreachable = createPool({
      connectionString: database()
        .connectionString('rls_app', 'rls')
        .replace(`:${String(database().port)}/`, ':1/'),
      applicationName: 'db-test-rls',
      logger,
    });
    try {
      expect(await rowSecurityHoldsAtStartup(unreachable, startLogger)).toBe(true);
      expect(lines.join('')).toContain('row-level security not checked at startup');
    } finally {
      await unreachable.end();
    }
  });
});

describe('silo databases (service silo)', () => {
  const TENANT = '5a5a5a5a-0000-4000-8000-00000000005a';
  const OTHER = '6b6b6b6b-0000-4000-8000-00000000006b';
  let admin: pg.Pool;

  function silo(): {
    admin: pg.Pool;
    connectAdmin: (db: string) => Promise<pg.Client>;
    service: string;
    tenantId: string;
  } {
    return {
      admin,
      async connectAdmin(db) {
        const client = new pg.Client({
          connectionString: database().connectionString(SUPERUSER, db),
        });
        await client.connect();
        return client;
      },
      service: 'silo',
      tenantId: TENANT,
    };
  }

  beforeAll(() => {
    admin = createPool({
      connectionString: database().connectionString(SUPERUSER, 'postgres'),
      applicationName: 'db-test-silo',
      logger,
    });
  });

  afterAll(async () => {
    await admin.end();
  });

  it('creates the tenant database for the service, migrates it as the migrator, and keeps row-level security', async () => {
    const name = await createSiloDatabase(silo());
    expect(name).toBe(siloDatabaseName('silo', TENANT));
    expect(name).toBe('silo_5a5a5a5a00004000800000000000005a');
    // Idempotent: a second run changes nothing and does not fail.
    await expect(createSiloDatabase(silo())).resolves.toBe(name);

    const migrated = await migrate('silo_migrator', name, TENANT_SCOPED, 'silo');
    expect(migrated).toHaveLength(1);
    const pool = createPool({
      connectionString: withDatabase(database().connectionString('silo_app', 'silo'), name),
      applicationName: 'db-test-silo',
      logger,
    });
    try {
      expect(await rowSecurityProblems(pool)).toEqual([]);
      await withTenantTransaction(pool, TENANT, async (client) => {
        await client.query('INSERT INTO items (tenant_id, label) VALUES ($1, $2)', [TENANT, 'x']);
      });
      const unfiltered = await pool.query('SELECT label FROM items');
      expect(unfiltered.rows).toEqual([]);
      await expect(pool.query('CREATE TABLE intruder (id int)')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await pool.end();
    }
    expect(await listSiloDatabases(admin, 'silo')).toEqual([name]);
  });

  it('refuses migrations by another service in the silo database, and by the migrator in a foreign database', async () => {
    const name = siloDatabaseName('silo', TENANT);
    await expect(migrate('rls_migrator', name, TENANT_SCOPED, 'rls')).rejects.toThrow();
    await expect(migrate('silo_migrator', 'silo', TENANT_SCOPED, 'rls')).rejects.toThrow(
      MigrationRoleError,
    );
  });

  it('keeps out of the list a database of that name the migrator does not own', async () => {
    const foreign = siloDatabaseName('silo', OTHER);
    await admin.query(`CREATE DATABASE "${foreign}"`);
    try {
      expect(await listSiloDatabases(admin, 'silo')).toEqual([siloDatabaseName('silo', TENANT)]);
    } finally {
      await admin.query(`DROP DATABASE "${foreign}"`);
    }
  });

  it('drops the silo database, also twice', async () => {
    await dropSiloDatabase(silo());
    await dropSiloDatabase(silo());
    expect(await listSiloDatabases(admin, 'silo')).toEqual([]);
  });
});

describe('a data backfill under FORCE row-level security (database backfill)', () => {
  let directory: string;
  let pool: pg.Pool;

  const labels = async (): Promise<string[]> =>
    (
      await query<{ label: string }>(
        SUPERUSER,
        'backfill',
        'SELECT label FROM items ORDER BY label',
      )
    ).map((row) => row.label);

  const addMigration = (name: string, lines: readonly string[]): void => {
    writeFileSync(path.join(directory, `${name}.sql`), `${lines.join('\n')}\n`);
  };

  beforeAll(async () => {
    directory = mkdtempSync(path.join(tmpdir(), 'migrations-backfill-'));
    writeFileSync(
      path.join(directory, '1765900000000_create-items.sql'),
      readFileSync(path.join(TENANT_SCOPED, '1765900000000_create-items.sql'), 'utf8'),
    );
    await migrate('backfill_migrator', 'backfill', directory);
    pool = createPool({
      connectionString: database().connectionString('backfill_app', 'backfill'),
      applicationName: 'db-test-backfill',
      logger,
    });
    for (const [tenantId, label] of [
      [TENANT_A, 'a-item'],
      [TENANT_B, 'b-item'],
    ] as const) {
      await withTenantTransaction(pool, tenantId, (client) =>
        client.query('INSERT INTO items (tenant_id, label) VALUES ($1, $2)', [tenantId, label]),
      );
    }
  });

  afterAll(async () => {
    await pool.end();
    rmSync(directory, { recursive: true, force: true });
  });

  // One test, because each step builds on the migrations and rows the previous one left.
  it('updates nothing when it ignores FORCE, every tenant row with NO FORCE and FORCE around it, and keeps FORCE when it fails', async () => {
    addMigration('1765900000001_backfill-naively', ["UPDATE items SET label = label || '-naive';"]);
    expect(await migrate('backfill_migrator', 'backfill', directory)).toEqual([
      '1765900000001_backfill-naively',
    ]);
    expect(await labels()).toEqual(['a-item', 'b-item']);

    addMigration('1765900000002_backfill', [
      '-- docs/adr/0011: the owner reads past row-level security only inside this transaction.',
      'ALTER TABLE items NO FORCE ROW LEVEL SECURITY;',
      "UPDATE items SET label = label || '-filled';",
      'ALTER TABLE items FORCE ROW LEVEL SECURITY;',
    ]);
    expect(await migrate('backfill_migrator', 'backfill', directory)).toEqual([
      '1765900000002_backfill',
    ]);
    expect(await labels()).toEqual(['a-item-filled', 'b-item-filled']);
    expect(await rowSecurityProblems(pool)).toEqual([]);

    addMigration('1765900000003_backfill-fails', [
      'ALTER TABLE items NO FORCE ROW LEVEL SECURITY;',
      "UPDATE items SET label = label || '-lost';",
      'SELECT 1 / 0;',
      'ALTER TABLE items FORCE ROW LEVEL SECURITY;',
    ]);
    await expect(migrate('backfill_migrator', 'backfill', directory)).rejects.toThrow(
      /division by zero/,
    );
    expect(await labels()).toEqual(['a-item-filled', 'b-item-filled']);
    expect(await rowSecurityProblems(pool)).toEqual([]);
  });
});
