import path from 'node:path';
import {
  createPool,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { OUTBOX_RELAY_SETTING } from '@workspace/messaging';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SERVICE_NAME } from '../src/config.ts';
import type { Tenant } from '../src/domain/tenant.ts';
import { postgresMemberStore } from '../src/infrastructure/postgres-member-store.ts';
import { ALICE, ATLAS, BOB, BOREAS, NOBODY } from '../test/support/fixtures.ts';

// The member store against a real database, migrated by the service's own migrations and used
// through the app role, as in production (docs/adr/0024). Each test starts from Atlas with alice as
// its only member, and Boreas with bob.

const logger = createLogger({ name: 'tenancy-members-it', level: 'silent' });
const NOW = new Date('2026-12-27T10:00:00.000Z');
let postgres: TestPostgres | undefined;
let appPool: pg.Pool | undefined;
let migratorPool: pg.Pool | undefined;

function app(): pg.Pool {
  if (appPool === undefined) throw new Error('no app pool');
  return appPool;
}

function migrator(): pg.Pool {
  if (migratorPool === undefined) throw new Error('no migrator pool');
  return migratorPool;
}

async function provision(tenant: Tenant, members: readonly string[]): Promise<void> {
  await withTenantTransaction(app(), tenant.id, async (client) => {
    await client.query(
      'INSERT INTO tenants (id, slug, name, placement, created_at) VALUES ($1, $2, $3, $4, $5)',
      [tenant.id, tenant.slug, tenant.name, tenant.placement, tenant.createdAt],
    );
    for (const subject of members) {
      await client.query(
        'INSERT INTO memberships (tenant_id, subject, created_at) VALUES ($1, $2, $3)',
        [tenant.id, subject, NOW],
      );
    }
  });
}

/** The outbox as the relay sees it (all tenants). */
async function outbox(): Promise<{ tenant_id: string; type: string; payload: unknown }[]> {
  return withSettingsTransaction(app(), { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<{ tenant_id: string; type: string; payload: unknown }>(
      'SELECT tenant_id, type, payload FROM outbox ORDER BY occurred_at, id',
    );
    return rows;
  });
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  const migratorUrl = postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME);
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: migratorUrl,
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  migratorPool = createPool({
    connectionString: migratorUrl,
    applicationName: 'tenancy-it',
    logger,
  });
  appPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'tenancy-members-it',
    logger,
  });
});

afterAll(async () => {
  await appPool?.end();
  await migratorPool?.end();
  await postgres?.stop();
});

beforeEach(async () => {
  await migrator().query('TRUNCATE tenants, memberships, outbox CASCADE');
  await provision(ATLAS, [ALICE]);
  await provision(BOREAS, [BOB]);
});

const store = () => postgresMemberStore(app());

describe('postgresMemberStore', () => {
  it('adds a member without a role, with its event, and lists the tenant’s members only', async () => {
    await expect(store().add(ATLAS.id, { subject: BOB, since: NOW }, 3, 'req-1')).resolves.toBe(
      'added',
    );
    await expect(store().list(ATLAS.id)).resolves.toEqual([
      { subject: ALICE, since: NOW },
      { subject: BOB, since: NOW },
    ]);
    await expect(store().list(BOREAS.id)).resolves.toEqual([{ subject: BOB, since: NOW }]);
    const events = await outbox();
    expect(events).toEqual([
      {
        tenant_id: ATLAS.id,
        type: 'tenancy.member.added.v1',
        payload: { subject: BOB, version: expect.any(Number) as number },
      },
    ]);
  });

  it('removes a member with its event, at the version reserved, later than the addition', async () => {
    await store().add(ATLAS.id, { subject: BOB, since: NOW }, null, 'req-1');
    await expect(store().has(ATLAS.id, BOB)).resolves.toBe(true);
    const reserved = await store().nextVersion(ATLAS.id);
    await expect(store().remove(ATLAS.id, BOB, reserved, 'req-2', NOW)).resolves.toBe(true);
    await expect(store().remove(ATLAS.id, BOB, reserved + 1, 'req-3', NOW)).resolves.toBe(false);
    await expect(store().has(ATLAS.id, BOB)).resolves.toBe(false);
    // Bob is still Boreas's: a removal from one tenant leaves the others alone.
    await expect(store().list(BOREAS.id)).resolves.toEqual([{ subject: BOB, since: NOW }]);
    const events = await outbox();
    const byType = (type: string) => events.find((event) => event.type === type);
    const version = (event: (typeof events)[number] | undefined) =>
      z.object({ version: z.number() }).parse(event?.payload).version;
    expect(events).toHaveLength(2);
    expect(version(byType('tenancy.member.removed.v1'))).toBe(reserved);
    expect(version(byType('tenancy.member.removed.v1'))).toBeGreaterThan(
      version(byType('tenancy.member.added.v1')),
    );
  });

  it('keeps a member added again after a removal was reserved, and deletes it at a later reservation', async () => {
    await store().add(ATLAS.id, { subject: BOB, since: NOW }, null, 'req-1');
    const older = await store().nextVersion(ATLAS.id);
    // Another removal of Bob completes, and Bob is added again, before the older one deletes.
    const other = await store().nextVersion(ATLAS.id);
    await expect(store().remove(ATLAS.id, BOB, other, 'req-2', NOW)).resolves.toBe(true);
    await store().add(ATLAS.id, { subject: BOB, since: NOW }, null, 'req-3');
    await expect(store().remove(ATLAS.id, BOB, older, 'req-4', NOW)).resolves.toBe(false);
    await expect(store().has(ATLAS.id, BOB)).resolves.toBe(true);
    const events = await outbox();
    // The older removal wrote no event.
    expect(events.map((event) => event.type).sort()).toEqual([
      'tenancy.member.added.v1',
      'tenancy.member.added.v1',
      'tenancy.member.removed.v1',
    ]);
    const later = await store().nextVersion(ATLAS.id);
    await expect(store().remove(ATLAS.id, BOB, later, 'req-5', NOW)).resolves.toBe(true);
    await expect(store().has(ATLAS.id, BOB)).resolves.toBe(false);
  });

  it('refuses a member beyond the limit, and an existing one, without an event', async () => {
    await expect(store().add(ATLAS.id, { subject: BOB, since: NOW }, 1, 'r')).resolves.toBe(
      'limit',
    );
    await expect(store().add(ATLAS.id, { subject: ALICE, since: NOW }, null, 'r')).resolves.toBe(
      'exists',
    );
    await expect(store().list(ATLAS.id)).resolves.toHaveLength(1);
    expect(await outbox()).toEqual([]);
  });

  it('lets two additions at the last free place not both pass the limit', async () => {
    const results = await Promise.all([
      store().add(ATLAS.id, { subject: BOB, since: NOW }, 2, 'r'),
      store().add(ATLAS.id, { subject: NOBODY, since: NOW }, 2, 'r'),
    ]);
    expect(results.toSorted()).toEqual(['added', 'limit']);
    await expect(store().list(ATLAS.id)).resolves.toHaveLength(2);
    expect(await outbox()).toHaveLength(1);
  });

  it('counts the members only after another addition holding the tenant has committed', async () => {
    // Deterministic: another transaction holds the tenant row and fills the last place meanwhile.
    // Without the lock the addition would count one member, and pass.
    let adding: Promise<string> | undefined;
    let settled = false;
    await withTenantTransaction(app(), ATLAS.id, async (client) => {
      await client.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [ATLAS.id]);
      adding = store().add(ATLAS.id, { subject: BOB, since: NOW }, 2, 'r');
      void adding.finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(false);
      await client.query(
        'INSERT INTO memberships (tenant_id, subject, created_at) VALUES ($1, $2, $3)',
        [ATLAS.id, NOBODY, NOW],
      );
    });
    await expect(adding).resolves.toBe('limit');
    await expect(store().list(ATLAS.id)).resolves.toHaveLength(2);
  });

  it('adds no member to a tenant that is not active', async () => {
    await withTenantTransaction(app(), ATLAS.id, (client) =>
      client.query("UPDATE tenants SET status = 'provisioning' WHERE id = $1", [ATLAS.id]),
    );
    await expect(store().add(ATLAS.id, { subject: BOB, since: NOW }, null, 'r')).resolves.toBe(
      'inactive',
    );
    expect(await outbox()).toEqual([]);
  });

  it('cannot reach another tenant’s members through a tenant id it does not hold', async () => {
    const unknown = 'c3c3c3c3-0000-4000-8000-0000000000c3';
    await expect(store().list(unknown)).resolves.toEqual([]);
    await expect(store().add(unknown, { subject: BOB, since: NOW }, null, 'r')).resolves.toBe(
      'inactive',
    );
    await expect(store().has(unknown, BOB)).resolves.toBe(false);
    await expect(store().remove(unknown, BOB, 1, 'r', NOW)).resolves.toBe(false);
  });
});
