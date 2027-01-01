// Events this service publishes (docs/adr/0012, docs/adr/0013): they tell every other service to
// forget cached decisions, and the audit trail what changed. The types and payloads are the
// contract in @workspace/contracts (access-v1.ts, access-v2.ts); a test keeps these in step with it.
import { z } from 'zod';
import {
  MAX_ROLE_NAME,
  PERMISSION_KEY_FORM,
  ROLE_KEY,
  type Assignment,
  type Role,
  type RoleNames,
} from '../domain/access.ts';

export const ASSIGNMENTS_CHANGED = 'access.assignments.changed.v1';
export const ROLE_CHANGED = 'access.role.changed.v1';

/** The same rule as subjectSchema in @workspace/contracts; a test keeps them equal. */
export const assignmentsChangedPayload = z.strictObject({
  subject: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[\x21-\x7e]+$/),
});
export const roleChangedPayload = z.strictObject({ roleId: z.uuid() });

export const MEMBERSHIP_APPLIED = 'access.membership.applied.v1';

export const membershipAppliedPayload = z.strictObject({
  subject: assignmentsChangedPayload.shape.subject,
  requestId: z.uuid(),
});

/** The answer to a tenancy.member.added.v1 event (docs/adr/0015). */
export function membershipApplied(
  subject: string,
  requestId: string,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = membershipAppliedPayload.parse({ subject, requestId });
  return { type: MEMBERSHIP_APPLIED, payload, correlationId, occurredAt };
}

/** An event to publish together with the change it reports (through the outbox). */
export interface OutgoingEvent {
  readonly type: string;
  readonly payload: unknown;
  /** The request (or event) that caused it; consumers log it. */
  readonly correlationId: string;
  readonly occurredAt: Date;
}

/** What the subject may do in the tenant changed: its roles, or whether it is a member. */
export function assignmentsChanged(
  subject: string,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = assignmentsChangedPayload.parse({ subject });
  return { type: ASSIGNMENTS_CHANGED, payload, correlationId, occurredAt };
}

export function roleChanged(
  roleId: string,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = roleChangedPayload.parse({ roleId });
  return { type: ROLE_CHANGED, payload, correlationId, occurredAt };
}

// Version 2 of the role event (docs/adr/0036), published next to version 1: what the role was
// before and is after, for the audit trail. Version 1 still tells services to forget decisions.
export const ROLE_CHANGED_V2 = 'access.role.changed.v2';

/** The same rules as roleState in @workspace/contracts (access-v2.ts); a test keeps them equal. */
const roleState = z.strictObject({
  name: z.string().regex(ROLE_KEY),
  names: z.record(z.string().regex(/^[a-z]{2}$/), z.string().min(1).max(MAX_ROLE_NAME)).optional(),
  // More than MAX_ROLE_PERMISSIONS: a role of before docs/adr/0060 may hold 200.
  permissions: z.array(z.string().regex(PERMISSION_KEY_FORM)).min(1).max(200),
});

const changedBy = assignmentsChangedPayload.shape.subject;

export const roleChangedV2Payload = z.discriminatedUnion('change', [
  z.strictObject({ roleId: z.uuid(), change: z.literal('created'), after: roleState, changedBy }),
  z.strictObject({
    roleId: z.uuid(),
    change: z.literal('updated'),
    before: roleState,
    after: roleState,
    changedBy,
  }),
  z.strictObject({ roleId: z.uuid(), change: z.literal('deleted'), before: roleState, changedBy }),
]);

/** A role's key, names and permissions, sorted: the only facts of it the event carries. */
function stateOf(role: Role): z.input<typeof roleState> {
  return { name: role.key, names: { ...role.names }, permissions: [...role.permissions].sort() };
}

function payloadOf(change: RoleChange): object {
  switch (change.change) {
    case 'created':
      return { roleId: change.after.id, change: 'created', after: stateOf(change.after) };
    case 'updated':
      return {
        roleId: change.before.id,
        change: 'updated',
        before: stateOf(change.before),
        after: stateOf(change.after),
      };
    case 'deleted':
      return { roleId: change.before.id, change: 'deleted', before: stateOf(change.before) };
  }
}

/** What a role change was: a new role, an edit from one state to another, or a deletion. */
export type RoleChange =
  | { readonly change: 'created'; readonly after: Role }
  | { readonly change: 'updated'; readonly before: Role; readonly after: Role }
  | { readonly change: 'deleted'; readonly before: Role };

export function roleChangedV2(
  change: RoleChange,
  by: string,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const payload = roleChangedV2Payload.parse({ ...payloadOf(change), changedBy: by });
  return { type: ROLE_CHANGED_V2, payload, correlationId, occurredAt };
}

// Version 2 of the assignment event (docs/adr/0061), published next to version 1 when someone gives
// or takes a role: which role, and who did it, for the audit trail.
export const ASSIGNMENTS_CHANGED_V2 = 'access.assignments.changed.v2';

/** The same rules as assignmentsChangedV2Payload in @workspace/contracts; a test keeps them equal. */
export const assignmentsChangedV2Payload = z.strictObject({
  change: z.enum(['given', 'taken']),
  subject: assignmentsChangedPayload.shape.subject,
  role: z.strictObject({
    roleId: z.uuid().optional(),
    key: z.string().regex(ROLE_KEY),
    names: roleState.shape.names,
  }),
  resource: z
    .strictObject({
      type: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
      id: z
        .string()
        .min(1)
        .max(200)
        .regex(/^[A-Za-z0-9._:-]+$/),
    })
    .optional(),
  changedBy,
});

/** A role by what people read: its key and names; no names for a system role the catalog dropped. */
export interface NamedRole {
  readonly key: string;
  readonly names?: RoleNames | undefined;
}

export function assignmentsChangedV2(
  {
    change,
    assignment,
    role,
  }: {
    readonly change: 'given' | 'taken';
    readonly assignment: Assignment;
    readonly role: NamedRole;
  },
  by: string,
  correlationId: string,
  occurredAt: Date,
): OutgoingEvent {
  const { scope } = assignment;
  const payload = assignmentsChangedV2Payload.parse({
    change,
    subject: assignment.subject,
    role: {
      ...(assignment.role.kind === 'tenant' ? { roleId: assignment.role.roleId } : {}),
      key: role.key,
      ...(role.names === undefined ? {} : { names: { ...role.names } }),
    },
    ...(scope.kind === 'resource' ? { resource: { type: scope.type, id: scope.id } } : {}),
    changedBy: by,
  });
  return { type: ASSIGNMENTS_CHANGED_V2, payload, correlationId, occurredAt };
}
