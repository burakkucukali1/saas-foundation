// Tenant provisioning (docs/adr/0015): the steps of the saga and the rules for running it again.
import { isTenantSlug, PLACEMENTS, type Placement } from './tenant.ts';

/** A tenant is served only when active; provisioning and failed tenants are not. */
export const TENANT_STATUSES = ['provisioning', 'active', 'failed'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

/**
 * The saga's steps, in order. Each step can run again without harm, so a run that stopped half-way
 * resumes at the first step that is not done. Compensation runs the done steps' undo in reverse.
 * - register: the tenant (status provisioning) and the saga's state
 * - databases: the silo databases of the tenant-data services (silo placement only)
 * - owner: the owner's membership; the access service gives them the owner role and confirms
 * - activate: the tenant becomes active; services learn its placement from the event
 */
export const PROVISIONING_STEPS = ['register', 'databases', 'owner', 'activate'] as const;
export type ProvisioningStep = (typeof PROVISIONING_STEPS)[number];

/**
 * running: going forward. compensating: undoing; a run that finds this finishes the undo, never
 * goes forward from it. completed and failed: ended.
 */
export const SAGA_STATES = ['running', 'compensating', 'completed', 'failed'] as const;
export type SagaState = (typeof SAGA_STATES)[number];

/**
 * How a tenant came to be (docs/adr/0039): an operator's CLI, or a signed-in user who made it for
 * themselves. A copy of TENANT_ORIGINS in @workspace/contracts (test/self-service.test.ts keeps them
 * equal): the domain imports no package.
 */
export const TENANT_ORIGINS = ['operator', 'self-service'] as const;
export type TenantOrigin = (typeof TENANT_ORIGINS)[number];

/** What the operator, or a user for themselves, asks for. */
export interface ProvisioningRequest {
  readonly slug: string;
  readonly name: string;
  /** The owner's user id at the identity provider (the token's sub claim). */
  readonly owner: string;
  readonly placement: Placement;
  /**
   * The operator's when left out. Kept from the run that registered the tenant: a later run that
   * finishes it, from the CLI or not, never changes it.
   */
  readonly origin?: TenantOrigin;
}

/** A tenant's provisioning as stored: the request, the tenant's status and the saga's progress. */
export interface ProvisioningSaga {
  readonly tenantId: string;
  readonly request: ProvisioningRequest;
  readonly status: TenantStatus;
  readonly state: SagaState;
  readonly completedSteps: readonly ProvisioningStep[];
  readonly attempts: number;
}

export class ProvisioningRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProvisioningRuleError';
  }
}

const MAX_NAME_LENGTH = 200;
const MAX_SUBJECT_LENGTH = 255;

/** Checks a request against the registry's rules; throws ProvisioningRuleError. */
export function validateProvisioningRequest(request: ProvisioningRequest): ProvisioningRequest {
  if (!isTenantSlug(request.slug)) {
    throw new ProvisioningRuleError(
      'The slug must be 3 to 63 lowercase letters, digits and inner hyphens.',
    );
  }
  const name = request.name.trim();
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
    throw new ProvisioningRuleError(`The name must be 1 to ${String(MAX_NAME_LENGTH)} characters.`);
  }
  if (request.owner.length === 0 || request.owner.length > MAX_SUBJECT_LENGTH) {
    throw new ProvisioningRuleError(
      `The owner must be a user id of 1 to ${String(MAX_SUBJECT_LENGTH)} characters.`,
    );
  }
  if (!PLACEMENTS.includes(request.placement)) {
    throw new ProvisioningRuleError(`The placement must be one of ${PLACEMENTS.join(', ')}.`);
  }
  return { ...request, name };
}

/**
 * A second run for a slug must ask for the same tenant; anything else is a conflict. The origin is
 * not compared: it is how the tenant started, and the run that finishes it keeps it.
 */
export function isSameRequest(a: ProvisioningRequest, b: ProvisioningRequest): boolean {
  return (
    a.slug === b.slug && a.name === b.name && a.owner === b.owner && a.placement === b.placement
  );
}

/** The steps a run still has to do, in order. */
export function remainingSteps(completed: readonly ProvisioningStep[]): ProvisioningStep[] {
  return PROVISIONING_STEPS.filter((step) => !completed.includes(step));
}
