// Use case driven by the tenancy service's provisioned event (docs/adr/0039): a tenant a user made
// for themselves starts on the self-service plan. It runs inside the consumer's transaction, which
// also records the event in the inbox, so each event is applied once.
import { SELF_SERVICE_PLAN, type PlanKey } from '../domain/catalog.ts';

/** Port: writes of one consumer transaction. The PostgreSQL adapter binds it to that transaction. */
export interface TenantWriter {
  /**
   * Locks the tenant and puts it on `plan` only when it has no plan yet; true when it did. An
   * operator or billing may have put it on one already, and that one stays.
   */
  startOn(plan: PlanKey): Promise<boolean>;
}

/** What entitlement needs of tenancy.tenant.provisioned.v1. */
export interface ProvisionedTenant {
  /** How the tenant came to be; an event from before Stage 34 names none: an operator's. */
  readonly origin: 'operator' | 'self-service' | undefined;
}

export interface TenantUseCases {
  /** The plan the tenant started on; undefined when it was left as it was. */
  tenantProvisioned(writer: TenantWriter, tenant: ProvisionedTenant): Promise<PlanKey | undefined>;
}

export function tenantUseCases(): TenantUseCases {
  return {
    async tenantProvisioned(writer, tenant) {
      // An operator's tenant stays on the default plan until someone assigns another.
      if (tenant.origin !== 'self-service') return undefined;
      // A first plan, not a change: no plan.changed event, so nobody is told of a change that never
      // happened. The members gauge keeps counting as before.
      return (await writer.startOn(SELF_SERVICE_PLAN)) ? SELF_SERVICE_PLAN : undefined;
    },
  };
}
