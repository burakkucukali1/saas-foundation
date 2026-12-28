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
} as const;

/**
 * Orders the membership events of one subject in one tenant: a later change has a higher version.
 * Events can arrive out of order (retries, parallel handling), so a consumer applies an event only
 * if its version is higher than the last one it applied for that subject (docs/adr/0015).
 */
export const membershipVersion = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const memberAddedPayload = z.strictObject({
  subject: subjectSchema,
  version: membershipVersion,
  /** A system role the access service gives the member tenant-wide; the first member gets `owner`. */
  systemRole: z
    .custom<SystemRole>(
      (value) => typeof value === 'string' && SYSTEM_ROLE_KEYS.some((key) => key === value),
      'must be a system role',
    )
    .optional(),
});

export const memberRemovedPayload = z.strictObject({
  subject: subjectSchema,
  version: membershipVersion,
});

export const tenantProvisionedPayload = z.strictObject({ placement: z.enum(PLACEMENTS) });

// The invitation events (docs/adr/0035) name the invitation and the users involved, never the
// address it went to: audit records are append-only and could not forget it.
export const invitationCreatedPayload = z.strictObject({
  invitationId: z.uuid(),
  /** The member who invited. */
  invitedBy: subjectSchema,
  expiresAt: z.iso.datetime(),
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

export type MemberAddedPayload = z.infer<typeof memberAddedPayload>;
export type InvitationCreatedPayload = z.infer<typeof invitationCreatedPayload>;
export type InvitationAcceptedPayload = z.infer<typeof invitationAcceptedPayload>;
export type InvitationRevokedPayload = z.infer<typeof invitationRevokedPayload>;
export type MemberRemovedPayload = z.infer<typeof memberRemovedPayload>;
export type TenantProvisionedPayload = z.infer<typeof tenantProvisionedPayload>;
