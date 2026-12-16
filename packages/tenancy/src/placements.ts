// Where each tenant's data lives, as this service knows it (docs/adr/0015): a read model fed by the
// tenancy service's `tenancy.tenant.provisioned.v1` events, in the table `tenant_placements` of the
// service's own database (the template's placements migration). A tenant this service has not heard
// of yet is not served: its data could be in a silo that the service does not know.
import {
  PLACEMENTS,
  TENANCY_EVENTS,
  tenantProvisionedPayload,
  type Placement,
} from '@workspace/contracts';
import { withTenantTransaction } from '@workspace/db';
import { eventHandler, type EventHandler } from '@workspace/messaging';
import type pg from 'pg';

export { PLACEMENTS };
export type { Placement };

/** The consumer's name for the tenancy service's lifecycle events: queues `<service>.tenancy-tenants…`. */
export const PLACEMENT_CONSUMER = 'tenancy-tenants';

/** The tenant is unknown to this service: not provisioned yet, or the event has not arrived yet. */
export class TenantNotProvisionedError extends Error {
  constructor() {
    super('The tenant is not provisioned for this service (yet).');
    this.name = 'TenantNotProvisionedError';
  }
}

/** Reads the tenant's placement from the read model; undefined for an unknown tenant. */
export async function readPlacement(
  pool: pg.Pool,
  tenantId: string,
): Promise<Placement | undefined> {
  const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
    client.query<{ placement: string }>(
      'SELECT placement FROM tenant_placements WHERE tenant_id = $1',
      [tenantId],
    ),
  );
  const placement = rows[0]?.placement;
  return PLACEMENTS.find((known) => known === placement);
}

/**
 * Records a placement, as the tenancy service's event does. Also for tests and for a one-off backfill
 * of tenants provisioned before this service existed. A placement never changes once recorded
 * (moving a tenant is not supported yet): a different one is an error, the same one is a no-op.
 */
export async function recordPlacement(
  client: pg.PoolClient,
  tenantId: string,
  placement: Placement,
  at: Date,
): Promise<void> {
  const { rows } = await client.query<{ placement: string }>(
    `INSERT INTO tenant_placements (tenant_id, placement, recorded_at) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id) DO UPDATE SET recorded_at = tenant_placements.recorded_at
     RETURNING placement`,
    [tenantId, placement, at],
  );
  if (rows[0]?.placement !== placement) {
    throw new Error(
      `The tenant is placed in ${rows[0]?.placement ?? 'nothing'} already, not ${placement}.`,
    );
  }
}

/** The handlers of the placement consumer: one per tenancy lifecycle event it needs. */
export function placementHandlers(): Readonly<Record<string, EventHandler>> {
  return {
    [TENANCY_EVENTS.tenantProvisioned]: eventHandler(
      tenantProvisionedPayload,
      async (event, { client }) => {
        await recordPlacement(
          client,
          event.tenantId,
          event.payload.placement,
          new Date(event.occurredAt),
        );
      },
    ),
  };
}
