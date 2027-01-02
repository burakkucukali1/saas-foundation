import path from 'node:path';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { OUTBOX_RELAY_SETTING } from '@workspace/messaging';
import {
  backendPid,
  startTestPostgres,
  untilBlockedBy,
  type TestPostgres,
} from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  entitlementUseCases,
  LimitExceededError,
  type PlanAssignment,
} from '../src/application/entitlements.ts';
import { membershipUseCases } from '../src/application/memberships.ts';
import { subscriptionUseCases, type SubscriptionChange } from '../src/application/subscriptions.ts';
import { tenantUseCases, type ProvisionedTenant } from '../src/application/tenants.ts';
import { SERVICE_NAME } from '../src/config.ts';
import { postgresEntitlementStore } from '../src/infrastructure/postgres-entitlement-store.ts';
import { postgresMembershipWriter } from '../src/infrastructure/postgres-membership-writer.ts';
import { postgresSubscriptionWriter } from '../src/infrastructure/postgres-subscription-writer.ts';
import { postgresTenantWriter } from '../src/infrastructure/postgres-tenant-writer.ts';

// The PostgreSQL adapters against a real database, migrated by the service's own migrations and used
// through the app role, as in production. Each test starts from empty tables.

const logger = createLogger({ name: 'entitlement-it', level: 'silent' });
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

/** The service that measures `api-calls` (the catalog's example). */
const GATEWAY = 'gateway';
/** What a change made with src/cli.ts names. */
const COMMAND_LINE = { kind: 'operator', operator: 'entitlement-cli' };
// Fictional tenants.
const TENANT_A = '0a0a0a0a-0000-4000-8000-00000000000a';
const TENANT_B = '0b0b0b0b-0000-4000-8000-00000000000b';
const NOW = new Date('2026-12-15T10:00:00.000Z');

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  const migratorUrl = postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME);
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: migratorUrl,
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  migratorPool = createPool({ connectionString: migratorUrl, applicationName: 'it', logger });
  appPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'entitlement-it',
    logger,
    // Enough connections for the concurrency tests to really run in parallel.
    max: 25,
  });
});

afterAll(async () => {
  await appPool?.end();
  await migratorPool?.end();
  await postgres?.stop();
});

beforeEach(async () => {
  await migrator().query(
    'TRUNCATE tenant_entitlements, memberships, usage_counters, subscription_versions, outbox',
  );
});

function useCases() {
  return entitlementUseCases({ store: postgresEntitlementStore(app()), clock: () => NOW });
}

/** Applies a membership event as the consumer does: in one tenant transaction. */
function member(
  tenantId: string,
  subject: string,
  version: number,
  added: boolean,
  correlationId = `evt-${subject}-${String(version)}`,
): Promise<void> {
  const memberships = membershipUseCases({ clock: () => NOW });
  return withTenantTransaction(app(), tenantId, async (client) => {
    const writer = postgresMembershipWriter(client, tenantId);
    const change = { subject, version };
    await (added
      ? memberships.memberAdded(writer, change, correlationId)
      : memberships.memberRemoved(writer, change, correlationId));
  });
}

/** The outbox as the relay sees it (all tenants). */
async function outbox(): Promise<{ tenant_id: string; type: string; payload: unknown }[]> {
  return withSettingsTransaction(app(), { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<{ tenant_id: string; type: string; payload: unknown }>(
      'SELECT tenant_id, type, payload FROM outbox ORDER BY occurred_at, type',
    );
    return rows;
  });
}

describe('the entitlement tables', () => {
  it('are under row-level security that the app role cannot bypass', async () => {
    expect(await rowSecurityProblems(app())).toEqual([]);
    const { rows } = await withTenantTransaction(app(), TENANT_A, async (client) => {
      await client.query('INSERT INTO tenant_entitlements (tenant_id) VALUES ($1)', [TENANT_A]);
      return client.query('SELECT tenant_id FROM tenant_entitlements');
    });
    expect(rows).toEqual([{ tenant_id: TENANT_A }]);
    const other = await withTenantTransaction(app(), TENANT_B, (client) =>
      client.query('SELECT tenant_id FROM tenant_entitlements'),
    );
    expect(other.rows).toEqual([]);
    await expect(
      withTenantTransaction(app(), TENANT_B, (client) =>
        client.query(
          'INSERT INTO usage_counters (tenant_id, meter, period_start, used) VALUES ($1, $2, $3, 0)',
          [TENANT_A, 'api-calls', '2026-12-01'],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('refuse a period that does not start on the first of a month', async () => {
    await expect(
      withTenantTransaction(app(), TENANT_A, (client) =>
        client.query(
          'INSERT INTO usage_counters (tenant_id, meter, period_start, used) VALUES ($1, $2, $3, 0)',
          [TENANT_A, 'api-calls', '2026-12-02'],
        ),
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe('postgresEntitlementStore', () => {
  it('reads a tenant it has not heard of as the default plan with nothing used', async () => {
    expect(await useCases().getEntitlements(TENANT_A)).toMatchObject({
      plan: { key: 'free' },
      meters: [{ used: 0 }, { used: 0 }],
    });
  });

  it('records usage with its event in one transaction, and nothing for a refusal', async () => {
    await useCases().recordUsage(TENANT_A, 'api-calls', 1000, GATEWAY, 'req-1');
    await expect(
      useCases().recordUsage(TENANT_A, 'api-calls', 1, GATEWAY, 'req-2'),
    ).rejects.toThrow(LimitExceededError);
    expect((await useCases().getEntitlements(TENANT_A)).meters[1]?.used).toBe(1000);
    expect(await outbox()).toEqual([
      {
        tenant_id: TENANT_A,
        type: 'entitlement.limit.reached.v1',
        payload: { meter: 'api-calls', limit: 1000, used: 1000, periodStart: '2026-12-01' },
      },
    ]);
  });

  it('never grants past the limit, however many recordings run at once', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, index) =>
        useCases().recordUsage(TENANT_A, 'api-calls', 100, GATEWAY, `req-${String(index)}`),
      ),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(10);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(LimitExceededError);
    }
    expect((await useCases().getEntitlements(TENANT_A)).meters[1]?.used).toBe(1000);
    expect((await outbox()).map(({ type }) => type)).toEqual(['entitlement.limit.reached.v1']);
  });

  it('keeps counters of tenants apart', async () => {
    await useCases().recordUsage(TENANT_A, 'api-calls', 1000, GATEWAY, 'req-1');
    expect(await useCases().recordUsage(TENANT_B, 'api-calls', 7, GATEWAY, 'req-2')).toMatchObject({
      used: 7,
    });
  });

  it('assigns a plan with plan.changed, and then grants by the new plan', async () => {
    expect(await useCases().assignPlan(TENANT_A, 'standard', 'op-1')).toEqual({
      plan: 'standard',
      previousPlan: 'free',
      changed: true,
    });
    expect(await useCases().assignPlan(TENANT_A, 'standard', 'op-2')).toMatchObject({
      changed: false,
    });
    expect(
      await useCases().recordUsage(TENANT_A, 'api-calls', 5000, GATEWAY, 'req-1'),
    ).toMatchObject({
      limit: 100_000,
    });
    expect(await outbox()).toEqual([
      {
        tenant_id: TENANT_A,
        type: 'entitlement.plan.changed.v1',
        payload: { plan: 'standard', previousPlan: 'free', actor: COMMAND_LINE },
      },
    ]);
  });

  it('applies concurrent plan assignments one after another', async () => {
    const plans = ['standard', 'enterprise'];
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        useCases().assignPlan(TENANT_A, plans[index % 2] ?? 'standard', `op-${String(index)}`),
      ),
    );
    // Applied one after another, the changes form one unbroken chain from the default plan to the
    // stored one: every plan is left as often as it is entered, except the first (left once more)
    // and the last (entered once more). Two that read the same plan at once break it.
    const changes = results.filter(({ changed }) => changed);
    const final = (await useCases().getEntitlements(TENANT_A)).plan.key;
    for (const plan of ['free', ...plans]) {
      const left = changes.filter(({ previousPlan }) => previousPlan === plan).length;
      const entered = changes.filter((change) => change.plan === plan).length;
      expect(left - entered, plan).toBe(Number(plan === 'free') - Number(plan === final));
    }
    expect(await outbox()).toHaveLength(changes.length);
  });

  it('makes a recording wait for a plan change in progress, and decide by the new plan', async () => {
    await useCases().assignPlan(TENANT_A, 'enterprise', 'op-1');
    // An operator's downgrade that holds the tenant row as assignPlan does, and has not written
    // yet: only a row lock, which the recording's INSERT ... ON CONFLICT DO NOTHING does not wait for.
    const operator = await app().connect();
    try {
      await operator.query('BEGIN');
      await operator.query("SELECT set_config('app.tenant_id', $1, true)", [TENANT_A]);
      await operator.query(
        'SELECT plan_key FROM tenant_entitlements WHERE tenant_id = $1 FOR NO KEY UPDATE',
        [TENANT_A],
      );
      const recording = useCases().recordUsage(TENANT_A, 'api-calls', 5000, GATEWAY, 'req-1');
      // Without the share lock it would read the committed plan (enterprise) and finish now.
      await untilBlockedBy(migrator(), await backendPid(operator), recording);
      await operator.query(
        "UPDATE tenant_entitlements SET plan_key = 'free', plan_assigned_at = now() WHERE tenant_id = $1",
        [TENANT_A],
      );
      await operator.query('COMMIT');
      await expect(recording).rejects.toThrow(LimitExceededError);
    } finally {
      operator.release();
    }
    expect((await useCases().getEntitlements(TENANT_A)).meters[1]?.used).toBe(0);
  });

  it('makes a plan change wait for a recording in progress, and see its usage', async () => {
    await useCases().assignPlan(TENANT_A, 'enterprise', 'op-1');
    await useCases().recordUsage(TENANT_A, 'api-calls', 1, GATEWAY, 'req-0');
    await migrator().query('TRUNCATE outbox');
    // Another recording of the same counter holds its row, so the recording below stops there,
    // after it has read the plan (enterprise) under its share lock.
    const other = await app().connect();
    try {
      await other.query('BEGIN');
      await other.query("SELECT set_config('app.tenant_id', $1, true)", [TENANT_A]);
      await other.query(
        "SELECT used FROM usage_counters WHERE tenant_id = $1 AND meter = 'api-calls' FOR UPDATE",
        [TENANT_A],
      );
      const recording = useCases().recordUsage(TENANT_A, 'api-calls', 4999, GATEWAY, 'req-1');
      const recorder = await untilBlockedBy(migrator(), await backendPid(other), recording);
      const downgrade = useCases().assignPlan(TENANT_A, 'free', 'op-2');
      // Without the share lock the downgrade would commit now, and the recording then grant 4999
      // by the old plan, over the new limit, with no limit.reached.
      await untilBlockedBy(migrator(), recorder, downgrade);
      await other.query('COMMIT');
      await expect(recording).resolves.toMatchObject({ used: 5000, limit: null });
      await expect(downgrade).resolves.toMatchObject({ changed: true });
    } finally {
      other.release();
    }
    expect((await outbox()).map(({ type, payload }) => [type, payload])).toEqual([
      [
        'entitlement.limit.reached.v1',
        { meter: 'api-calls', limit: 1000, used: 5000, periodStart: '2026-12-01' },
      ],
      [
        'entitlement.plan.changed.v1',
        { plan: 'free', previousPlan: 'enterprise', actor: COMMAND_LINE },
      ],
    ]);
  });

  it('publishes limit.reached for usage a downgrade leaves at its new limit', async () => {
    await useCases().assignPlan(TENANT_A, 'standard', 'op-1');
    await useCases().recordUsage(TENANT_A, 'api-calls', 2000, GATEWAY, 'req-1');
    await member(TENANT_A, 'user-a', 1, true);
    await migrator().query('TRUNCATE outbox');
    await useCases().assignPlan(TENANT_A, 'free', 'op-2');
    expect(await outbox()).toEqual([
      {
        tenant_id: TENANT_A,
        type: 'entitlement.limit.reached.v1',
        payload: { meter: 'api-calls', limit: 1000, used: 2000, periodStart: '2026-12-01' },
      },
      {
        tenant_id: TENANT_A,
        type: 'entitlement.plan.changed.v1',
        payload: { plan: 'free', previousPlan: 'standard', actor: COMMAND_LINE },
      },
    ]);
  });
});

describe("the operator's actions (docs/adr/0038)", () => {
  it('records a read in the tenant’s outbox, with the read', async () => {
    const found = await useCases().getEntitlementsForOperator(TENANT_A, 'operator-service', 'op-1');
    expect(found.plan.key).toBe('free');
    expect(await outbox()).toEqual([
      {
        tenant_id: TENANT_A,
        type: 'entitlement.operator.acted.v1',
        payload: { action: 'plan.show', operator: 'operator-service' },
      },
    ]);
  });

  it('records a change with the plan change, also one to the plan it had', async () => {
    await useCases().assignPlanForOperator(TENANT_A, 'team', 'operator-service', 'op-1');
    await useCases().assignPlanForOperator(TENANT_A, 'team', 'operator-service', 'op-2');
    expect((await useCases().getEntitlements(TENANT_A)).plan.key).toBe('team');
    // The use cases' clock stands still here, so the outbox's order is by type.
    const acted = { action: 'plan.change', operator: 'operator-service' };
    expect((await outbox()).map((row) => [row.tenant_id, row.type, row.payload])).toEqual([
      [TENANT_A, 'entitlement.operator.acted.v1', acted],
      [TENANT_A, 'entitlement.operator.acted.v1', acted],
      [
        TENANT_A,
        'entitlement.plan.changed.v1',
        {
          plan: 'team',
          previousPlan: 'free',
          actor: { kind: 'operator', operator: 'operator-service' },
        },
      ],
    ]);
  });

  it('changes nothing when the record cannot be written: the change and the record are one transaction', async () => {
    await migrator().query(
      `CREATE FUNCTION refuse_operator_record() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'fictional outbox failure'; END $$`,
    );
    await migrator().query(
      `CREATE TRIGGER refuse_operator_record BEFORE INSERT ON outbox FOR EACH ROW
       WHEN (NEW.type = 'entitlement.operator.acted.v1') EXECUTE FUNCTION refuse_operator_record()`,
    );
    try {
      await expect(
        useCases().assignPlanForOperator(TENANT_A, 'team', 'operator-service', 'op-1'),
      ).rejects.toThrow('fictional outbox failure');
      await expect(
        useCases().getEntitlementsForOperator(TENANT_A, 'operator-service', 'op-2'),
      ).rejects.toThrow('fictional outbox failure');
    } finally {
      await migrator().query('DROP TRIGGER IF EXISTS refuse_operator_record ON outbox');
      await migrator().query('DROP FUNCTION IF EXISTS refuse_operator_record()');
    }
    expect((await useCases().getEntitlements(TENANT_A)).plan.key).toBe('free');
    expect(await outbox()).toEqual([]);
  });
});

describe('postgresMembershipWriter', () => {
  it('counts a removal delivered twice once', async () => {
    await member(TENANT_A, 'user-a', 1, true);
    await member(TENANT_A, 'user-b', 1, true);
    await member(TENANT_A, 'user-a', 2, false);
    await member(TENANT_A, 'user-a', 2, false);
    expect((await useCases().getEntitlements(TENANT_A)).meters[0]?.used).toBe(1);
  });

  it('counts members and ignores stale events', async () => {
    await member(TENANT_A, 'user-a', 1, true);
    await member(TENANT_A, 'user-b', 1, true);
    await member(TENANT_A, 'user-a', 3, false);
    await member(TENANT_A, 'user-a', 2, true);
    await member(TENANT_A, 'user-b', 1, true);
    expect((await useCases().getEntitlements(TENANT_A)).meters[0]?.used).toBe(1);
    expect((await useCases().getEntitlements(TENANT_B)).meters[0]?.used).toBe(0);
  });

  it('counts exactly and reports the limit once when members arrive at once', async () => {
    await Promise.all(
      Array.from({ length: 8 }, (_, index) => member(TENANT_A, `user-${String(index)}`, 1, true)),
    );
    expect((await useCases().getEntitlements(TENANT_A)).meters[0]?.used).toBe(8);
    expect(await outbox()).toEqual([
      {
        tenant_id: TENANT_A,
        type: 'entitlement.limit.reached.v1',
        payload: { meter: 'members', limit: 3, used: 3 },
      },
    ]);
  });
});

/** Applies billing's subscription event as the consumer does: in one tenant transaction. */
function subscription(
  tenantId: string,
  change: SubscriptionChange,
): Promise<PlanAssignment | 'stale'> {
  return withTenantTransaction(app(), tenantId, (client) =>
    subscriptionUseCases({ clock: () => NOW }).subscriptionChanged(
      postgresSubscriptionWriter(client, tenantId),
      change,
      `evt-billing-${String(change.version)}`,
    ),
  );
}

describe('billing’s subscription events', () => {
  it('put the tenant on the paid plan and back on the default plan, versions forwards only', async () => {
    await useCases().assignPlan(TENANT_A, 'solo', 'op-1');
    expect(await subscription(TENANT_A, { plan: 'team', status: 'active', version: 1 })).toEqual({
      plan: 'team',
      previousPlan: 'solo',
      changed: true,
    });
    expect((await useCases().getEntitlements(TENANT_A)).plan.key).toBe('team');
    expect(await subscription(TENANT_A, { plan: null, status: 'ended', version: 3 })).toMatchObject(
      { plan: 'free' },
    );
    // Version 2 arrives late: nothing changes.
    expect(await subscription(TENANT_A, { plan: 'team', status: 'active', version: 2 })).toBe(
      'stale',
    );
    expect((await useCases().getEntitlements(TENANT_A)).plan.key).toBe('free');
    expect((await useCases().getEntitlements(TENANT_B)).plan.key).toBe('free');
  });

  it('keep their versions to their tenant', async () => {
    await subscription(TENANT_A, { plan: 'team', status: 'active', version: 5 });
    const seen = await withTenantTransaction(app(), TENANT_B, async (client) => {
      const { rowCount } = await client.query('SELECT 1 FROM subscription_versions');
      return rowCount;
    });
    expect(seen).toBe(0);
    expect(
      await subscription(TENANT_B, { plan: 'team', status: 'active', version: 1 }),
    ).toMatchObject({ changed: true });
  });
});

/** Applies a provisioned event as the consumer does: in one tenant transaction. */
function provisioned(tenantId: string, tenant: ProvisionedTenant): Promise<string | undefined> {
  return withTenantTransaction(app(), tenantId, (client) =>
    tenantUseCases().tenantProvisioned(postgresTenantWriter(client, tenantId), tenant),
  );
}

describe('the provisioned event (docs/adr/0039)', () => {
  it('starts a self-service tenant on the self-service plan, without a plan.changed event', async () => {
    await member(TENANT_A, 'owner-a', 1, true);
    expect(await provisioned(TENANT_A, { origin: 'self-service' })).toBe('solo');
    const entitlements = await useCases().getEntitlements(TENANT_A);
    expect(entitlements.plan.key).toBe('solo');
    // The owner was counted before the plan came, and still is.
    expect(entitlements.meters.find((meter) => meter.meter === 'members')?.used).toBe(1);
    expect((await outbox()).map((event) => event.type)).not.toContain(
      'entitlement.plan.changed.v1',
    );
  });

  it('keeps the plan of a subscription that was applied before the event came', async () => {
    await subscription(TENANT_A, { plan: 'team', status: 'active', version: 1 });
    expect(await provisioned(TENANT_A, { origin: 'self-service' })).toBeUndefined();
    expect((await useCases().getEntitlements(TENANT_A)).plan.key).toBe('team');
  });

  it("keeps a plan the tenant has already, and leaves an operator's tenant as it is", async () => {
    await useCases().assignPlan(TENANT_A, 'team', 'op-1');
    expect(await provisioned(TENANT_A, { origin: 'self-service' })).toBeUndefined();
    expect((await useCases().getEntitlements(TENANT_A)).plan.key).toBe('team');

    expect(await provisioned(TENANT_B, { origin: 'operator' })).toBeUndefined();
    expect(await provisioned(TENANT_B, { origin: undefined })).toBeUndefined();
    expect((await useCases().getEntitlements(TENANT_B)).plan.key).toBe('free');
  });
});
