import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { memberConfirmedPayload, TENANCY_EVENTS } from '@workspace/contracts';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { OUTBOX_RELAY_SETTING } from '@workspace/messaging';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVICE_NAME } from '../src/config.ts';
import { postgresMemberStore } from '../src/infrastructure/postgres-member-store.ts';
import { ALICE, ATLAS, BOB, BOREAS, NOBODY } from '../test/support/fixtures.ts';

// The migration that tells the access service who is a member (docs/adr/0057), on a database that
// had members before it: the earlier migrations run first, then rows are written, then this one.

const MIGRATIONS = path.join(import.meta.dirname, '..', 'migrations');
const CONFIRM = '1767600000000_confirm-members.sql';
const logger = createLogger({ name: 'tenancy-confirm-it', level: 'silent' });
const NOW = new Date('2026-12-27T10:00:00.000Z');
const earlier = mkdtempSync(path.join(tmpdir(), 'tenancy-migrations-'));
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
  for (const file of readdirSync(MIGRATIONS).filter((each) => each < CONFIRM)) {
    cpSync(path.join(MIGRATIONS, file), path.join(earlier, file));
  }
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  await migrate(earlier);
  pool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'tenancy-confirm-it',
    logger,
  });
  for (const [tenant, status, subjects] of [
    [ATLAS, 'active', [ALICE, BOB]],
    [BOREAS, 'provisioning', [NOBODY]],
  ] as const) {
    await withTenantTransaction(pool, tenant.id, async (client) => {
      await client.query(
        `INSERT INTO tenants (id, slug, name, placement, created_at, status)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenant.id, tenant.slug, tenant.name, tenant.placement, tenant.createdAt, status],
      );
      for (const subject of subjects) {
        await client.query(
          'INSERT INTO memberships (tenant_id, subject, created_at) VALUES ($1, $2, $3)',
          [tenant.id, subject, NOW],
        );
      }
    });
  }
});

afterAll(async () => {
  await pool.end();
  await postgres.stop();
  rmSync(earlier, { recursive: true, force: true });
});

describe('the migration that confirms the members of before', () => {
  it('sends one event per member, also of a tenant being provisioned, and ends a removal under way', async () => {
    const store = postgresMemberStore(pool);
    // Bob's removal was reserved before the migration, and is completed after it.
    const reserved = await store.nextVersion(ATLAS.id);
    await migrate(MIGRATIONS);

    const events = await withSettingsTransaction(
      pool,
      { [OUTBOX_RELAY_SETTING]: 'on' },
      async (client) => {
        const { rows } = await client.query<{ tenant_id: string; type: string; payload: unknown }>(
          'SELECT tenant_id, type, payload FROM outbox',
        );
        return rows;
      },
    );
    expect(events.every((event) => event.type === TENANCY_EVENTS.memberConfirmed)).toBe(true);
    const payloads = events.map((event) => memberConfirmedPayload.parse(event.payload));
    expect(payloads.map((each) => each.subject).toSorted()).toEqual(
      [ALICE, BOB, NOBODY].toSorted(),
    );
    expect(events.filter((event) => event.tenant_id === BOREAS.id)).toHaveLength(1);
    expect(payloads.every((each) => each.version > reserved)).toBe(true);

    expect(await store.remove(ATLAS.id, BOB, ALICE, reserved, 'r', NOW)).toBe(false);
    expect(await store.has(ATLAS.id, BOB)).toBe(true);
    const next = await store.nextVersion(ATLAS.id);
    expect(await store.remove(ATLAS.id, BOB, ALICE, next, 'r', NOW)).toBe(true);
    // Every table is under forced row-level security again (docs/adr/0011).
    expect(await rowSecurityProblems(pool)).toEqual([]);
  });
});
