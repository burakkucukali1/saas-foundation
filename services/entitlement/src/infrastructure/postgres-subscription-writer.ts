// Adapter of the SubscriptionWriter port: the writes of one billing event, in the consumer's tenant
// transaction (the inbox row is part of it), so an event is applied exactly once.
import type pg from 'pg';
import type { SubscriptionWriter } from '../application/subscriptions.ts';
import { assignPlanIn, lockTenantRow } from './postgres-entitlement-store.ts';

export function postgresSubscriptionWriter(
  client: pg.PoolClient,
  tenantId: string,
): SubscriptionWriter {
  return {
    async applyVersion(version) {
      // The tenant lock first, as every plan change takes it, so the lock order stays the same.
      await lockTenantRow(client, tenantId);
      // The WHERE keeps the highest version: an older event updates nothing.
      const { rowCount } = await client.query(
        `INSERT INTO subscription_versions (tenant_id, version) VALUES ($1, $2)
         ON CONFLICT (tenant_id) DO UPDATE SET version = EXCLUDED.version
         WHERE subscription_versions.version < EXCLUDED.version`,
        [tenantId, version],
      );
      return rowCount === 1;
    },

    assignPlan: (periodStart, decide) => assignPlanIn(client, tenantId, periodStart, decide),
  };
}
