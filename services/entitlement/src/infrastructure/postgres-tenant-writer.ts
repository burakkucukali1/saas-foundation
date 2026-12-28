// Adapter of the TenantWriter port: the write of one provisioned event, in the consumer's tenant
// transaction (the inbox row is part of it), so an event is applied exactly once.
import type pg from 'pg';
import type { TenantWriter } from '../application/tenants.ts';
import { lockTenantRow } from './postgres-entitlement-store.ts';

export function postgresTenantWriter(client: pg.PoolClient, tenantId: string): TenantWriter {
  return {
    async startOn(plan) {
      // The tenant lock first, as every plan change takes it, so the lock order stays the same.
      await lockTenantRow(client, tenantId);
      const { rowCount } = await client.query(
        `UPDATE tenant_entitlements SET plan_key = $2, plan_assigned_at = now()
          WHERE tenant_id = $1 AND plan_key IS NULL`,
        [tenantId, plan],
      );
      return rowCount === 1;
    },
  };
}
