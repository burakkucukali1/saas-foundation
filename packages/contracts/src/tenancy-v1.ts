// Version 1 of the tenancy service's events (docs/adr/0015). The provisioning saga publishes them
// through the tenancy outbox under the tenancy broker user; the tenant is the envelope's. A change
// that is not backwards compatible is a new version next to this one, never an edit of it.
import { z } from 'zod';
import { subjectSchema } from './access-v1.ts';
import { SYSTEM_ROLE_KEYS, type SystemRole } from './permissions.ts';

/** Where a tenant's data lives: the shared databases (pool) or its own (silo); docs/adr/0004. */
export const PLACEMENTS = ['pool', 'silo'] as const;
export type Placement = (typeof PLACEMENTS)[number];

export const TENANCY_EVENTS = {
  /** A subject became a member of the tenant, with a system role to give, if any. */
  memberAdded: 'tenancy.member.added.v1',
  /**
   * A subject is a member of the tenant, as it was before: no change, but news to a service that
   * did not keep memberships until now (docs/adr/0057). A migration sends it once per membership.
   */
  memberConfirmed: 'tenancy.member.confirmed.v1',
  /** A subject is no longer a member of the tenant: everything it was given there goes. */
  memberRemoved: 'tenancy.member.removed.v1',
  /** The tenant is provisioned and active; services learn where its data lives. */
  tenantProvisioned: 'tenancy.tenant.provisioned.v1',
  /** A member invited someone to the tenant by email (docs/adr/0035). */
  invitationCreated: 'tenancy.invitation.created.v1',
  /** An invitation was accepted: its subject became a member (with its own `member.added`). */
  invitationAccepted: 'tenancy.invitation.accepted.v1',
  /** An invitation was withdrawn before it was accepted, or its email could not be sent. */
  invitationRevoked: 'tenancy.invitation.revoked.v1',
  /** An operator read the tenant's data (docs/adr/0038): one record per tenant it saw. */
  operatorActed: 'tenancy.operator.acted.v1',
} as const;

/**
 * Orders the membership events of one subject in one tenant: a later change has a higher version.
 * Events can arrive out of order (retries, parallel handling), so a consumer applies an event only
 * if its version is higher than the last one it applied for that subject (docs/adr/0015).
 */
export const membershipVersion = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const systemRole = z.custom<SystemRole>(
  (value) => typeof value === 'string' && SYSTEM_ROLE_KEYS.some((key) => key === value),
  'must be a system role',
);

/** The role an invitation offers: a system role by key, or a role of the tenant by id. */
export const invitedRole = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('system'), key: systemRole }),
  z.strictObject({ kind: z.literal('tenant'), roleId: z.uuid() }),
]);

export const memberAddedPayload = z.strictObject({
  subject: subjectSchema,
  version: membershipVersion,
  /** A system role the access service gives the member tenant-wide; the first member gets `owner`. */
  systemRole: systemRole.optional(),
  /**
   * The role the accepted invitation offered, and the member who offered it. Added compatibly in
   * Stage 48 (docs/adr/0052). It is a wish, not a decision: the access service gives the role
   * tenant-wide only if `grantedBy` may still give it when the event is applied.
   */
  grant: z.strictObject({ role: invitedRole, grantedBy: subjectSchema }).optional(),
});

export const memberConfirmedPayload = z.strictObject({
  subject: subjectSchema,
  version: membershipVersion,
});

export const memberRemovedPayload = z.strictObject({
  subject: subjectSchema,
  version: membershipVersion,
  /**
   * The member who removed it. Added compatibly (docs/adr/0061); absent in an event from before, and
   * when a provisioning that failed takes the first member back.
   */
  removedBy: subjectSchema.optional(),
});

/**
 * How a tenant came to be (docs/adr/0039): an operator provisioned it, or a signed-in user made it
 * for themselves. The entitlement service starts a self-service tenant on its self-service plan.
 */
export const TENANT_ORIGINS = ['operator', 'self-service'] as const;
export type TenantOrigin = (typeof TENANT_ORIGINS)[number];

export const tenantProvisionedPayload = z.strictObject({
  placement: z.enum(PLACEMENTS),
  /** Added compatibly in Stage 34: an event without it is an operator's (docs/adr/0039). */
  origin: z.enum(TENANT_ORIGINS).optional(),
});

// The invitation events (docs/adr/0035) name the invitation and the users involved, never the
// address it went to: audit records are append-only and could not forget it.
export const invitationCreatedPayload = z.strictObject({
  invitationId: z.uuid(),
  /** The member who invited. */
  invitedBy: subjectSchema,
  expiresAt: z.iso.datetime(),
  /**
   * The role it offers, if any. Added compatibly (docs/adr/0066); absent in an event from before.
   */
  role: invitedRole.optional(),
});

export const invitationAcceptedPayload = z.strictObject({
  invitationId: z.uuid(),
  /** The user who accepted it, now a member. */
  subject: subjectSchema,
});

export const invitationRevokedPayload = z.strictObject({
  invitationId: z.uuid(),
  /** The member who withdrew it. */
  revokedBy: subjectSchema,
  /** `withdrawn` by a member, or `not-sent`: the mail server did not take its email. */
  reason: z.enum(['withdrawn', 'not-sent']),
});

/** What an operator did in tenancy (docs/adr/0038). */
export const TENANCY_OPERATOR_ACTIONS = ['tenants.list', 'tenant.show', 'members.list'] as const;

export const tenancyOperatorActionPayload = z.strictObject({
  action: z.enum(TENANCY_OPERATOR_ACTIONS),
  /** The operator's Keycloak client, such as `operator-service`. */
  operator: subjectSchema,
});

export type InvitedRole = z.infer<typeof invitedRole>;
export type MemberAddedPayload = z.infer<typeof memberAddedPayload>;
export type TenancyOperatorAction = (typeof TENANCY_OPERATOR_ACTIONS)[number];
export type TenancyOperatorActionPayload = z.infer<typeof tenancyOperatorActionPayload>;
export type InvitationCreatedPayload = z.infer<typeof invitationCreatedPayload>;
export type InvitationAcceptedPayload = z.infer<typeof invitationAcceptedPayload>;
export type InvitationRevokedPayload = z.infer<typeof invitationRevokedPayload>;
export type MemberRemovedPayload = z.infer<typeof memberRemovedPayload>;
export type TenantProvisionedPayload = z.infer<typeof tenantProvisionedPayload>;
