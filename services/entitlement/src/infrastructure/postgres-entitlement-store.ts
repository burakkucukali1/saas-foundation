// Infrastructure layer: adapters for the application's ports. SQL with parameters only.
// Every query runs in a tenant-scoped transaction (docs/adr/0010): row-level security limits it to
// that tenant even if a query forgot its tenant filter. The filters stay as a second line of defence
// and so that the primary keys led by tenant_id are used. Entitlement data is control-plane data: it
// stays in the service's own database for every tenant, pool or silo (docs/adr/0019).
import { withTenantTransaction } from '@workspace/db';
import { enqueueEvent } from '@workspace/messaging';
import type pg from 'pg';
import type { Decision, EntitlementStore, StoredUsage } from '../application/entitlements.ts';
import type { PlanKey } from '../domain/catalog.ts';

/** bigint arrives as text; usage stays far below 2^53 (MAX_QUANTITY per recording). */
function count(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error('A stored count is out of range.');
  return parsed;
}

async function writeEvents(
  client: pg.PoolClient,
  tenantId: string,
  decision: Decision<unknown, unknown>,
): Promise<void> {
  for (const event of decision.write?.events ?? []) {
    await enqueueEvent(client, { ...event, tenantId });
  }
}

/**
 * Locks the tenant's row for the transaction, creating it if the service has not heard of the
 * tenant yet. The no-op update makes a conflicting insert lock the row too; it names no key column,
 * so the lock is FOR NO KEY UPDATE.
 */
export async function lockTenantRow(
  client: pg.PoolClient,
  tenantId: string,
): Promise<{ planKey: string | undefined; members: number }> {
  const { rows } = await client.query<{ plan_key: string | null; members: number }>(
    `INSERT INTO tenant_entitlements (tenant_id) VALUES ($1)
     ON CONFLICT (tenant_id) DO UPDATE SET members = tenant_entitlements.members
     RETURNING plan_key, members`,
    [tenantId],
  );
  const row = rows[0];
  if (row === undefined) throw new Error('The tenant row was not returned.');
  return { planKey: row.plan_key ?? undefined, members: row.members };
}

async function countersOf(
  client: pg.PoolClient,
  tenantId: string,
  periodStart: string,
): Promise<Record<string, number>> {
  const { rows } = await client.query<{ meter: string; used: string }>(
    'SELECT meter, used FROM usage_counters WHERE tenant_id = $1 AND period_start = $2',
    [tenantId, periodStart],
  );
  return Object.fromEntries(rows.map(({ meter, used }) => [meter, count(used)]));
}

export function postgresEntitlementStore(pool: pg.Pool): EntitlementStore {
  return {
    async read(tenantId, periodStart, record = []) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        for (const event of record) await enqueueEvent(client, { ...event, tenantId });
        const tenant = await client.query<{ plan_key: string | null; members: number }>(
          'SELECT plan_key, members FROM tenant_entitlements WHERE tenant_id = $1',
          [tenantId],
        );
        const row = tenant.rows[0];
        return {
          planKey: row?.plan_key ?? undefined,
          members: row?.members ?? 0,
          counters: await countersOf(client, tenantId, periodStart),
        };
      });
    },

    async recordUsage(tenantId, counter, decide) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        // The tenant row under a share lock: a plan change (which locks it exclusively) waits for
        // this recording, and this recording for a plan change, so it decides by the plan that
        // holds when it commits. Recordings share it and still run side by side. Lock order is
        // tenant row, then counter, as everywhere, so no deadlock.
        await client.query(
          'INSERT INTO tenant_entitlements (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING',
          [tenantId],
        );
        const plan = await client.query<{ plan_key: string | null }>(
          'SELECT plan_key FROM tenant_entitlements WHERE tenant_id = $1 FOR SHARE',
          [tenantId],
        );
        // The counter row's lock serializes recordings of one meter and period: each one sees the
        // value the one before it wrote.
        const { rows } = await client.query<{ used: string }>(
          `INSERT INTO usage_counters (tenant_id, meter, period_start, used) VALUES ($1, $2, $3, 0)
           ON CONFLICT (tenant_id, period_start, meter) DO UPDATE SET used = usage_counters.used
           RETURNING used`,
          [tenantId, counter.meter, counter.periodStart],
        );
        const decision = decide({
          planKey: plan.rows[0]?.plan_key ?? undefined,
          used: count(rows[0]?.used ?? 0),
        });
        if (decision.write !== undefined) {
          await client.query(
            `UPDATE usage_counters SET used = $4
              WHERE tenant_id = $1 AND meter = $2 AND period_start = $3`,
            [tenantId, counter.meter, counter.periodStart, decision.write.value],
          );
          await writeEvents(client, tenantId, decision);
        }
        return decision.result;
      });
    },

    async assignPlan(tenantId, periodStart, decide) {
      return withTenantTransaction(pool, tenantId, (client) =>
        assignPlanIn(client, tenantId, periodStart, decide),
      );
    },
  };
}

/**
 * A plan change in the caller's tenant transaction: the store's own, or a consumer's (billing's
 * events). The exclusive tenant lock: recordings (share) and membership events wait, so the usage
 * read here stays what the decision sees until it commits.
 */
export async function assignPlanIn<T>(
  client: pg.PoolClient,
  tenantId: string,
  periodStart: string,
  decide: (current: StoredUsage) => Decision<T, PlanKey>,
): Promise<T> {
  const { planKey, members } = await lockTenantRow(client, tenantId);
  const decision = decide({
    planKey,
    members,
    counters: await countersOf(client, tenantId, periodStart),
  });
  if (decision.write !== undefined) {
    await client.query(
      `UPDATE tenant_entitlements SET plan_key = $2, plan_assigned_at = now()
        WHERE tenant_id = $1`,
      [tenantId, decision.write.value],
    );
    await writeEvents(client, tenantId, decision);
  }
  return decision.result;
}
