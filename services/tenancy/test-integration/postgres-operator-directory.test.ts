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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { OperatorAction } from '../src/application/operator.ts';
import { SERVICE_NAME } from '../src/config.ts';
import type { Tenant } from '../src/domain/tenant.ts';
import {
  OPERATOR_SETTING,
  postgresOperatorDirectory,
} from '../src/infrastructure/postgres-operator-directory.ts';
import { ALICE, ATLAS, BOB, BOREAS } from '../test/support/fixtures.ts';

// The operator's reads against a real database, migrated by the service's own migrations and used
// through the app role (docs/adr/0038). Atlas has alice, Boreas has bob and has failed to provision.

const logger = createLogger({ name: 'tenancy-operator-it', level: 'silent' });
const NOW = new Date('2026-12-28T10:00:00.000Z');
const ACTION: OperatorAction = {
  action: 'tenants.list',
  operator: 'operator-service',
  correlationId: 'req-operator',
  at: NOW,
};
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

async function provision(
  tenant: Tenant,
  status: string,
  members: readonly string[],
): Promise<void> {
  await withTenantTransaction(app(), tenant.id, async (client) => {
    await client.query(
      `INSERT INTO tenants (id, slug, name, placement, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenant.id, tenant.slug, tenant.name, tenant.placement, status, tenant.createdAt],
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
      'SELECT tenant_id, type, payload FROM outbox ORDER BY tenant_id',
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
  // One connection: every transaction reuses it, so a leaked setting would show.
  appPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'tenancy-operator-it',
    logger,
    max: 1,
  });
});

afterAll(async () => {
  await appPool?.end();
  await migratorPool?.end();
  await postgres?.stop();
});

beforeEach(async () => {
  await migrator().query('TRUNCATE tenants, memberships, invitations, outbox CASCADE');
  await provision(ATLAS, 'active', [ALICE]);
  await provision(BOREAS, 'failed', [BOB]);
});

describe("the operator's reads on the database", () => {
  it('lists every tenant, failed ones too, and records the action in each one’s outbox', async () => {
    const tenants = await postgresOperatorDirectory(app()).listTenants(10, undefined, ACTION);
    expect(tenants.map(({ slug, status }) => [slug, status])).toEqual([
      [ATLAS.slug, 'active'],
      [BOREAS.slug, 'failed'],
    ]);
    expect(await outbox()).toEqual(
      [ATLAS.id, BOREAS.id].sort().map((tenantId) => ({
        tenant_id: tenantId,
        type: 'tenancy.operator.acted.v1',
        payload: { action: 'tenants.list', operator: 'operator-service' },
      })),
    );
  });

  it('pages by slug', async () => {
    const page = await postgresOperatorDirectory(app()).listTenants(1, ATLAS.slug, ACTION);
    expect(page.map((tenant) => tenant.slug)).toEqual([BOREAS.slug]);
    expect((await outbox()).map((row) => row.tenant_id)).toEqual([BOREAS.id]);
  });

  it('finds a tenant by slug or id, and records only that tenant', async () => {
    const directory = postgresOperatorDirectory(app());
    const show = { ...ACTION, action: 'tenant.show' } as const;
    expect(await directory.findTenant({ slug: BOREAS.slug }, show)).toMatchObject({
      id: BOREAS.id,
      placement: 'silo',
      status: 'failed',
    });
    expect(await directory.findTenant({ id: ATLAS.id }, show)).toMatchObject({ slug: ATLAS.slug });
    expect(await directory.findTenant({ slug: 'no-such-tenant' }, show)).toBeUndefined();
    expect((await outbox()).map((row) => row.tenant_id).sort()).toEqual(
      [ATLAS.id, BOREAS.id].sort(),
    );
  });

  it("lists a tenant's members with the record, and nothing for a tenant that does not exist", async () => {
    const directory = postgresOperatorDirectory(app());
    const list = { ...ACTION, action: 'members.list' } as const;
    expect(await directory.listMembers(ATLAS.id, list)).toEqual([{ subject: ALICE, since: NOW }]);
    const missing = '0d0d0d0d-0000-4000-8000-00000000000d';
    expect(await directory.listMembers(missing, list)).toBeUndefined();
    expect(await outbox()).toEqual([
      expect.objectContaining({
        tenant_id: ATLAS.id,
        payload: { action: 'members.list', operator: 'operator-service' },
      }),
    ]);
  });

  it('lets the operator setting show tenants, and no memberships, invitations or outbox rows', async () => {
    await postgresOperatorDirectory(app()).listTenants(10, undefined, ACTION);
    const seen = await withSettingsTransaction(
      app(),
      { [OPERATOR_SETTING]: 'on' },
      async (client) => {
        const { rows } = await client.query<Record<string, string>>(
          `SELECT (SELECT count(*) FROM tenants)::text AS tenants,
                  (SELECT count(*) FROM memberships)::text AS memberships,
                  (SELECT count(*) FROM invitations)::text AS invitations,
                  (SELECT count(*) FROM outbox)::text AS outbox,
                  (SELECT count(*) FROM inbox)::text AS inbox,
                  (SELECT count(*) FROM provisioning_sagas)::text AS sagas`,
        );
        return rows[0];
      },
    );
    expect(seen).toEqual({
      tenants: '2',
      memberships: '0',
      invitations: '0',
      outbox: '0',
      inbox: '0',
      sagas: '0',
    });
  });

  it('lets the operator setting change no tenant: updates and deletes find none, inserts are refused', async () => {
    const operator = { [OPERATOR_SETTING]: 'on' };
    const updated = await withSettingsTransaction(app(), operator, (client) =>
      client.query("UPDATE tenants SET name = 'Renamed (fictional)'"),
    );
    const deleted = await withSettingsTransaction(app(), operator, (client) =>
      client.query('DELETE FROM tenants'),
    );
    expect([updated.rowCount, deleted.rowCount]).toEqual([0, 0]);
    await expect(
      withSettingsTransaction(app(), operator, (client) =>
        client.query(
          `INSERT INTO tenants (id, slug, name, placement, status, created_at)
           VALUES ('0e0e0e0e-0000-4000-8000-00000000000e', 'intruder', 'Intruder', 'pool', 'active', now())`,
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // Read back under the setting: FORCE row-level security hides the rows from the migrator too.
    const { rows } = await withSettingsTransaction(app(), operator, (client) =>
      client.query<{ name: string }>('SELECT name FROM tenants ORDER BY slug'),
    );
    expect(rows.map((row) => row.name)).toEqual([ATLAS.name, BOREAS.name]);
  });

  describe('when the record cannot be written', () => {
    // Boreas's record fails; Atlas's, written before it in the same read, must not stay behind.
    beforeEach(async () => {
      await migrator().query(
        `CREATE FUNCTION refuse_operator_record() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'fictional outbox failure'; END $$`,
      );
      await migrator().query(
        `CREATE TRIGGER refuse_operator_record BEFORE INSERT ON outbox FOR EACH ROW
         WHEN (NEW.type = 'tenancy.operator.acted.v1' AND NEW.tenant_id = '${BOREAS.id}')
         EXECUTE FUNCTION refuse_operator_record()`,
      );
    });

    afterEach(async () => {
      await migrator().query('DROP TRIGGER IF EXISTS refuse_operator_record ON outbox');
      await migrator().query('DROP FUNCTION IF EXISTS refuse_operator_record()');
    });

    it('answers nothing and leaves no record, for a page, a tenant and its members', async () => {
      const directory = postgresOperatorDirectory(app());
      await expect(directory.listTenants(10, undefined, ACTION)).rejects.toThrow(
        'fictional outbox failure',
      );
      await expect(directory.findTenant({ slug: BOREAS.slug }, ACTION)).rejects.toThrow(
        'fictional outbox failure',
      );
      await expect(directory.listMembers(BOREAS.id, ACTION)).rejects.toThrow(
        'fictional outbox failure',
      );
      expect(await outbox()).toEqual([]);
    });
  });

  it('leaves no setting behind on the connection', async () => {
    await postgresOperatorDirectory(app()).listTenants(10, undefined, ACTION);
    const { rows } = await app().query<{ n: string }>('SELECT count(*) AS n FROM tenants');
    expect(rows[0]?.n).toBe('0');
  });
});
