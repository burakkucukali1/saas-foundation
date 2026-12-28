// Presentation for events: maps the tenancy service's provisioned event (contract v1 in
// @workspace/contracts) to the use case. The consumer (main.ts) runs the handler in the event's
// tenant transaction and checks that the tenancy broker user published it.
import { TENANCY_EVENTS, tenantProvisionedPayload } from '@workspace/contracts';
import { eventHandler, type EventHandler, type HandlerContext } from '@workspace/messaging';
import type { TenantUseCases, TenantWriter } from '../../application/tenants.ts';

/**
 * The consumer's name: queues `entitlement.tenancy-tenant-plans…`. Not `tenancy-tenants`, the
 * placement consumer's name in services made from the template.
 */
export const TENANT_CONSUMER = 'tenancy-tenant-plans';

export function tenantHandlers(
  tenants: TenantUseCases,
  writerFor: (client: HandlerContext['client'], tenantId: string) => TenantWriter,
): Readonly<Record<string, EventHandler>> {
  return {
    [TENANCY_EVENTS.tenantProvisioned]: eventHandler(
      tenantProvisionedPayload,
      async (event, { client }) => {
        await tenants.tenantProvisioned(writerFor(client, event.tenantId), {
          origin: event.payload.origin,
        });
      },
    ),
  };
}
