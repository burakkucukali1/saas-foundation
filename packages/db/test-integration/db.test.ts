import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLogger, type Logger } from '@workspace/logger';
import { startTestPostgres, SUPERUSER, type TestPostgres } from '@workspace/testing';
import { RYUK_IMAGE } from '../../testing/src/postgres.ts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createPool,
  databaseReadiness,
  MigrationRoleError,
  runMigrations,
  withTransaction,
} from '../src/index.ts';

// Real PostgreSQL in a throwaway container, provisioned by the same script as the local stack.
// Every describe block uses its own service database, so the blocks do not depend on each other.

const VALID = path.join(import.meta.dirname, 'migrations', 'valid');
const BROKEN = path.join(import.meta.dirname, 'migrations', 'broken');

const logger: Logger = createLogger({ name: 'db-test', level: 'silent' });

let postgres: TestPostgres | undefined;

function database(): TestPostgres {
  if (postgres === undefined) throw new Error('PostgreSQL did not start');
  return postgres;
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: ['extra'] });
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
        'Migrations of access must run in the database access, not scratch.',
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
