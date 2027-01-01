import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVICE_NAME } from '../src/config.ts';
import { postgresAccessStore } from '../src/infrastructure/postgres-access-store.ts';
import { named, NOW, OTHER_TENANT, TENANT } from '../test/support/fixtures.ts';

// The migration that gives every role a name per language (docs/adr/0060), on a database that had
// roles before it: the earlier migrations run first, then rows are written, then this one.

const MIGRATIONS = path.join(import.meta.dirname, '..', 'migrations');
const ROLE_NAMES = '1767700000000_role-names.sql';
const logger = createLogger({ name: 'access-role-names-it', level: 'silent' });
const earlier = mkdtempSync(path.join(tmpdir(), 'access-migrations-'));
const READERS = '0c0c0c0c-0000-4000-8000-00000000000c';
let postgres: TestPostgres;
let pool: pg.Pool;

const migrate = (directory: string): Promise<string[]> =>
  runMigrations({
    service: SERVICE_NAME,
    connectionString: postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME),
    directory,
    logger,
  });

beforeAll(async () => {
  for (const file of readdirSync(MIGRATIONS).filter((each) => each < ROLE_NAMES)) {
    cpSync(path.join(MIGRATIONS, file), path.join(earlier, file));
  }
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  await migrate(earlier);
  pool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'access-role-names-it',
    logger,
  });
  for (const tenantId of [TENANT, OTHER_TENANT]) {
    await withTenantTransaction(pool, tenantId, (client) =>
      client.query(
        `INSERT INTO roles (tenant_id, id, name, permissions, created_at)
         VALUES ($1, $2, 'shift-leads', ARRAY['demo.items.read'], $3)`,
        [tenantId, READERS, NOW],
      ),
    );
  }
});

afterAll(async () => {
  await pool.end();
  await postgres.stop();
  rmSync(earlier, { recursive: true, force: true });
});

describe('the migration to a role name per language', () => {
  it('copies the one name of every tenant’s role into every language, and keeps it as the key', async () => {
    await migrate(MIGRATIONS);
    for (const tenantId of [TENANT, OTHER_TENANT]) {
      const stored = await withTenantTransaction(pool, tenantId, async (client) => {
        const { rows } = await client.query<{ name: string; names: unknown }>(
          'SELECT name, names FROM roles',
        );
        return rows;
      });
      expect(stored).toEqual([{ name: 'shift-leads', names: named('shift-leads') }]);
      await expect(postgresAccessStore(pool).listRoles(tenantId)).resolves.toMatchObject([
        { id: READERS, key: 'shift-leads', names: named('shift-leads') },
      ]);
    }
    // Every table is under forced row-level security again (docs/adr/0011).
    expect(await rowSecurityProblems(pool)).toEqual([]);
  });
});
