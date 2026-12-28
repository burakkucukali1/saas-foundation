// Application layer: what an operator may read in tenancy (docs/adr/0038). The presentation layer
// lets only the operator's own client through. Every read is recorded, for each tenant it shows,
// before it is answered, so an operator never sees a tenant's data without the tenant's audit trail
// saying so.
import type { TenantStatus } from '../domain/provisioning.ts';
import { isTenantSlug, type Tenant } from '../domain/tenant.ts';
import type { Member } from './members.ts';

/** A tenant as an operator sees it: also one being provisioned, or failed. */
export interface OperatorTenant extends Tenant {
  readonly status: TenantStatus;
}

/**
 * The operator's actions in tenancy, as its event contract names them (`tenancy.operator.acted.v1`);
 * a copy of TENANCY_OPERATOR_ACTIONS, which the application may not import. A test keeps them equal.
 */
export const OPERATOR_ACTIONS = ['tenants.list', 'tenant.show', 'members.list'] as const;
export type TenancyOperatorAction = (typeof OPERATOR_ACTIONS)[number];

/** Who did what, for the record of an operator's action. */
export interface OperatorAction {
  readonly action: TenancyOperatorAction;
  /** The operator's Keycloak client. */
  readonly operator: string;
  readonly correlationId: string;
  readonly at: Date;
}

/**
 * Port for the operator's reads. Each method records `action` for every tenant it returns data of,
 * in that tenant's outbox, and returns only once every record is written: no record, no data. A
 * failure after some records leaves them, which says more than happened, never less. Two
 * implementations: PostgreSQL (infrastructure) and in memory (tests).
 */
export interface OperatorDirectory {
  /** Every tenant, by slug, at most `limit` after `afterSlug`. */
  listTenants(
    limit: number,
    afterSlug: string | undefined,
    action: OperatorAction,
  ): Promise<OperatorTenant[]>;
  /** The tenant with this slug or id, or undefined. */
  findTenant(ref: TenantRef, action: OperatorAction): Promise<OperatorTenant | undefined>;
  /** The tenant's members, oldest first; undefined when there is no such tenant. */
  listMembers(tenantId: string, action: OperatorAction): Promise<Member[] | undefined>;
}

export type TenantRef = { readonly slug: string } | { readonly id: string };

export class OperatorTenantNotFoundError extends Error {
  constructor() {
    super('There is no such tenant.');
    this.name = 'OperatorTenantNotFoundError';
  }
}

export interface OperatorUseCases {
  listTenants(
    operator: string,
    page: { readonly limit: number; readonly afterSlug?: string },
    correlationId: string,
  ): Promise<OperatorTenant[]>;
  /** By slug, or by id when `ref` is a UUID. OperatorTenantNotFoundError if there is none. */
  showTenant(operator: string, ref: string, correlationId: string): Promise<OperatorTenant>;
  listMembers(operator: string, tenantId: string, correlationId: string): Promise<Member[]>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A slug or an id; undefined for anything that is neither, which no tenant has. */
export function tenantRef(value: string): TenantRef | undefined {
  if (UUID.test(value)) return { id: value.toLowerCase() };
  return isTenantSlug(value) ? { slug: value } : undefined;
}

export function operatorUseCases(dependencies: {
  readonly directory: OperatorDirectory;
  readonly clock: () => Date;
}): OperatorUseCases {
  const { directory, clock } = dependencies;
  const actionOf = (
    action: TenancyOperatorAction,
    operator: string,
    correlationId: string,
  ): OperatorAction => ({ action, operator, correlationId, at: clock() });

  return {
    listTenants(operator, page, correlationId) {
      return directory.listTenants(
        page.limit,
        page.afterSlug,
        actionOf('tenants.list', operator, correlationId),
      );
    },

    async showTenant(operator, ref, correlationId) {
      const parsed = tenantRef(ref);
      if (parsed === undefined) throw new OperatorTenantNotFoundError();
      const tenant = await directory.findTenant(
        parsed,
        actionOf('tenant.show', operator, correlationId),
      );
      if (tenant === undefined) throw new OperatorTenantNotFoundError();
      return tenant;
    },

    async listMembers(operator, tenantId, correlationId) {
      const members = await directory.listMembers(
        tenantId,
        actionOf('members.list', operator, correlationId),
      );
      if (members === undefined) throw new OperatorTenantNotFoundError();
      return members;
    },
  };
}
