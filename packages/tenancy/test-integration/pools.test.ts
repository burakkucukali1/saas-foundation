import path from 'node:path';
import {
  createPool,
  createSiloDatabase,
  siloDatabaseName,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger, type Logger } from '@workspace/logger';
import { TENANCY_EVENTS } from '@workspace/contracts';
import { startTestPostgres, SUPERUSER, type TestPostgres } from '@workspace/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  migrateServiceAndSilos,
  placementHandlers,
  readPlacement,
  recordPlacement,
  SiloRowSecurityError,
  TenantNotProvisionedError,
  tenantPools,
  type Placement,
  type ServiceTenantPools,
} from '../src/index.ts';

// Real PostgreSQL with a service `placed`: one pool tenant, one silo tenant, and one silo whose
// row-level security an operator has switched off by hand.

const SERVICE = 'placed';
const MIGRATIONS = path.join(import.meta.dirname, 'migrations');
const POOLED = '1a1a1a1a-0000-4000-8000-00000000001a';
const SILO = '2b2b2b2b-0000-4000-8000-00000000002b';
const BROKEN = '3c3c3c3c-0000-4000-8000-00000000003c';
const UNKNOWN = '4d4d4d4d-0000-4000-8000-00000000004d';

const logger: Logger = createLogger({ name: 'tenancy-test', level: 'silent' });

let postgres: TestPostgres | undefined;
let admin: pg.Pool | undefined;
let app: pg.Pool | undefined;
let applied: Record<string, string[]> = {};

function database(): TestPostgres {
  if (postgres === undefined) throw new Error('PostgreSQL did not start');
  return postgres;
}

function appPool(): pg.Pool {
  if (app === undefined) throw new Error('the app pool is missing');
  return app;
}

async function createSilo(tenantId: string): Promise<void> {
  if (admin === undefined) throw new Error('the admin pool is missing');
  await createSiloDatabase({
    admin,
    async connectAdmin(db) {
      const client = new pg.Client({
        connectionString: database().connectionString(SUPERUSER, db),
      });
      await client.connect();
      return client;
    },
    service: SERVICE,
    tenantId,
  });
}

async function place(tenantId: string, placement: Placement): Promise<void> {
  await withTenantTransaction(appPool(), tenantId, (client) =>
    recordPlacement(client, tenantId, placement, new Date('2026-01-01T00:00:00Z')),
  );
}

function pools(onSiloPool?: (pool: pg.Pool, database: string) => void): ServiceTenantPools {
  return tenantPools({
    pool: appPool(),
    service: SERVICE,
    connectionString: database().connectionString(`${SERVICE}_app`, SERVICE),
    logger,
    siloPoolSize: 2,
    ...(onSiloPool === undefined ? {} : { onSiloPool }),
  });
}

async function currentDatabase(pool: pg.Pool): Promise<string> {
  const { rows } = await pool.query<{ db: string; role: string }>(
    'SELECT current_database() AS db',
  );
  return rows[0]?.db ?? '';
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE] });
  admin = createPool({
    connectionString: postgres.connectionString(SUPERUSER, 'postgres'),
    applicationName: 'tenancy-test-admin',
    logger,
  });
  await createSilo(SILO);
  await createSilo(BROKEN);
  applied = await migrateServiceAndSilos({
    service: SERVICE,
    connectionString: postgres.connectionString(`${SERVICE}_migrator`, SERVICE),
    directory: MIGRATIONS,
    logger,
  });
  // An operator mistake the check must catch: the silo's table no longer forces row-level security.
  const owner = new pg.Client({
    connectionString: postgres.connectionString(
      `${SERVICE}_migrator`,
      siloDatabaseName(SERVICE, BROKEN),
    ),
  });
  await owner.connect();
  try {
    await owner.query('ALTER TABLE items NO FORCE ROW LEVEL SECURITY');
  } finally {
    await owner.end();
  }
  app = createPool({
    connectionString: postgres.connectionString(`${SERVICE}_app`, SERVICE),
    applicationName: 'tenancy-test',
    logger,
  });
  await place(POOLED, 'pool');
  await place(SILO, 'silo');
  await place(BROKEN, 'silo');
});

afterAll(async () => {
  await app?.end();
  await admin?.end();
  await postgres?.stop();
});

describe('migrateServiceAndSilos', () => {
  it('migrates the service database first, then every silo database of the service', () => {
    const silos = [siloDatabaseName(SERVICE, SILO), siloDatabaseName(SERVICE, BROKEN)].sort();
    expect(Object.keys(applied)).toEqual([SERVICE, ...silos]);
    for (const migrations of Object.values(applied)) {
      expect(migrations).toEqual(['1766400000000_create-tenant-placements']);
    }
  });
});

describe('placements', () => {
  it('reads a tenant placement, and nothing for a tenant the service has not heard of', async () => {
    expect(await readPlacement(appPool(), POOLED)).toBe('pool');
    expect(await readPlacement(appPool(), SILO)).toBe('silo');
    expect(await readPlacement(appPool(), UNKNOWN)).toBeUndefined();
  });

  it('keeps a recorded placement: the same one again is a no-op, another one is refused', async () => {
    await place(POOLED, 'pool');
    await expect(place(POOLED, 'silo')).rejects.toThrow(
      'The tenant is placed in pool already, not silo.',
    );
    expect(await readPlacement(appPool(), POOLED)).toBe('pool');
  });

  it('records the placement of a provisioned event, whoever the tenant comes from', async () => {
    const handler = placementHandlers()[TENANCY_EVENTS.tenantProvisioned];
    if (handler === undefined) throw new Error('no handler for the provisioned event');
    const payloads = {
      '5e5e5e5e-0000-4000-8000-00000000005e': { placement: 'pool', origin: 'self-service' },
      '6f6f6f6f-0000-4000-8000-00000000006f': { placement: 'pool', origin: 'operator' },
      '7a7a7a7a-0000-4000-8000-00000000007a': { placement: 'pool' },
    };
    for (const [tenantId, payload] of Object.entries(payloads)) {
      await withTenantTransaction(appPool(), tenantId, (client) =>
        handler.process(
          {
            id: tenantId,
            type: TENANCY_EVENTS.tenantProvisioned,
            tenantId,
            correlationId: 'placements-it',
            occurredAt: '2026-12-28T10:00:00.000Z',
            payload,
          },
          { client, logger },
        ),
      );
      expect(await readPlacement(appPool(), tenantId)).toBe('pool');
    }
  });

  it('shows a tenant only its own placement, under row-level security', async () => {
    const { rows } = await withTenantTransaction(appPool(), POOLED, (client) =>
      client.query<{ tenant_id: string }>('SELECT tenant_id FROM tenant_placements'),
    );
    expect(rows).toEqual([{ tenant_id: POOLED }]);
  });
});

describe('tenantPools', () => {
  it('refuses a tenant the service has not heard of', async () => {
    const tenants = pools();
    try {
      await expect(tenants.forTenant(UNKNOWN)).rejects.toBeInstanceOf(TenantNotProvisionedError);
    } finally {
      await tenants.end();
    }
  });

  it("gives a pool tenant the service's own pool", async () => {
    const tenants = pools();
    try {
      expect(await tenants.forTenant(POOLED)).toBe(appPool());
      expect(tenants.siloPools.size).toBe(0);
    } finally {
      await tenants.end();
    }
  });

  it("opens one pool on a silo tenant's own database, also for concurrent requests", async () => {
    const opened: string[] = [];
    const tenants = pools((_pool, db) => opened.push(db));
    try {
      const [first, second] = await Promise.all([
        tenants.forTenant(SILO),
        tenants.forTenant(SILO.toUpperCase()),
      ]);
      expect(first).toBe(second);
      expect(await tenants.forTenant(SILO)).toBe(first);
      expect(opened).toEqual([siloDatabaseName(SERVICE, SILO)]);
      expect(await currentDatabase(first)).toBe(siloDatabaseName(SERVICE, SILO));
      expect([...tenants.siloPools.keys()]).toEqual([siloDatabaseName(SERVICE, SILO)]);
    } finally {
      await tenants.end();
    }
    expect(tenants.siloPools.size).toBe(0);
  });

  it("keeps a silo tenant's rows in the silo and away from other tenants", async () => {
    const tenants = pools();
    try {
      const silo = await tenants.forTenant(SILO);
      await withTenantTransaction(silo, SILO, (client) =>
        client.query('INSERT INTO items (tenant_id, label) VALUES ($1, $2)', [SILO, 'siloed']),
      );
      const inSilo = await withTenantTransaction(silo, SILO, (client) =>
        client.query<{ label: string }>('SELECT label FROM items'),
      );
      expect(inSilo.rows).toEqual([{ label: 'siloed' }]);
      // The same app role in the silo, under the same row-level security.
      const asOther = await withTenantTransaction(silo, POOLED, (client) =>
        client.query('SELECT label FROM items'),
      );
      expect(asOther.rows).toEqual([]);
      const inPool = await withTenantTransaction(appPool(), SILO, (client) =>
        client.query('SELECT label FROM items'),
      );
      expect(inPool.rows).toEqual([]);
    } finally {
      await tenants.end();
    }
  });

  it('opens every silo database of the service at once, skipping one that fails its check', async () => {
    const opened: string[] = [];
    const tenants = pools((_pool, db) => opened.push(db));
    try {
      const silo = siloDatabaseName(SERVICE, SILO);
      expect(await tenants.openSilos()).toEqual([silo]);
      expect(opened).toEqual([silo]);
      // A later request uses the pool opened then.
      expect(await tenants.forTenant(SILO)).toBe(tenants.siloPools.get(silo));
      expect(opened).toEqual([silo]);
    } finally {
      await tenants.end();
    }
  });

  it('refuses a silo database whose row-level security does not hold, and keeps no pool for it', async () => {
    const opened: string[] = [];
    const tenants = pools((_pool, db) => opened.push(db));
    try {
      await expect(tenants.forTenant(BROKEN)).rejects.toBeInstanceOf(SiloRowSecurityError);
      // Not cached: a second request checks again instead of using the database.
      await expect(tenants.forTenant(BROKEN)).rejects.toThrow(
        `Row-level security does not hold in ${siloDatabaseName(SERVICE, BROKEN)}`,
      );
      expect(opened).toEqual([]);
      expect(tenants.siloPools.size).toBe(0);
    } finally {
      await tenants.end();
    }
  });
});
