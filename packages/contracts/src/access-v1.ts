// Version 1 of the access service's contract (docs/adr/0013): the decision API that other services
// call, and the events that tell them to forget cached decisions. A change that is not backwards
// compatible is a new version next to this one, never an edit of it.
import { z } from 'zod';
import { PERMISSION_KEY } from './permissions.ts';

/** A resource type, such as `note`: lowercase letters, digits and inner hyphens. */
export const RESOURCE_TYPE = /^[a-z][a-z0-9-]{0,62}$/;

/** A resource of a scope: its type and its id within the tenant. */
export const resourceRef = z.strictObject({
  type: z.string().regex(RESOURCE_TYPE),
  id: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._:-]+$/),
});

export type ResourceRef = z.infer<typeof resourceRef>;

/**
 * May the caller do `permission` in the tenant of the path, on `resource` when given? The caller is
 * the subject of the access token the request carries, never a value of the body.
 */
export const decisionRequest = z.strictObject({
  permission: z.string().regex(PERMISSION_KEY),
  resource: resourceRef.optional(),
});

export type DecisionRequest = z.infer<typeof decisionRequest>;

export const decisionResponse = z.strictObject({ allowed: z.boolean() });

export type DecisionResponse = z.infer<typeof decisionResponse>;

/** The decision endpoint of version 1, for a tenant. */
export function decisionPath(tenantId: string): string {
  return `/v1/tenants/${encodeURIComponent(tenantId)}/decisions`;
}

/** Keycloak's `sub` of the user an assignment is for. */
export const subjectSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x21-\x7e]+$/, 'must be printable ASCII without spaces');

/** Events of the access service; published through its outbox under its own broker user. */
export const ACCESS_EVENTS = {
  /** A subject's assignments in the tenant changed, or it joined or left: forget its decisions. */
  assignmentsChanged: 'access.assignments.changed.v1',
  /** A role of the tenant changed or was deleted: forget the tenant's decisions. */
  roleChanged: 'access.role.changed.v1',
  /**
   * The access service applied a `tenancy.member.added.v1` event (docs/adr/0015): the system role it
   * named is given, and the role an invitation offered if access allowed it (docs/adr/0052): this
   * event does not say which. Sent for every such event, also when nothing had to change, so the provisioning
   * saga can wait for it. `requestId` is the id of the tenancy event.
   */
  membershipApplied: 'access.membership.applied.v1',
} as const;

export const assignmentsChangedPayload = z.strictObject({ subject: subjectSchema });

export const roleChangedPayload = z.strictObject({ roleId: z.uuid() });

export const membershipAppliedPayload = z.strictObject({
  subject: subjectSchema,
  requestId: z.uuid(),
});
