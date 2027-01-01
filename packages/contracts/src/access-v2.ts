// Version 2 of the access service's role event (docs/adr/0036), published next to version 1
// (access-v1.ts), which stays as it is: v1 tells services to forget cached decisions, v2 says what a
// role was before and after a change, for the audit trail. A change that is not backwards compatible
// is a new version next to this one, never an edit of it.
import { z } from 'zod';
import { resourceRef, subjectSchema } from './access-v1.ts';
import { PERMISSION_KEY } from './permissions.ts';

/** A tenant role's key: lowercase letters, digits and inner hyphens, 1 to 63 characters. */
const ROLE_KEY = /^[a-z][a-z0-9-]{0,62}$/;

/** The most permissions one tenant role holds. */
const MAX_ROLE_PERMISSIONS = 200;

/**
 * Events of version 2 of the access service. A catalog of its own: the decision caches bind every
 * type of ACCESS_EVENTS, and these change no decision of their own.
 */
export const ACCESS_EVENTS_V2 = {
  /**
   * A tenant role was created, changed or deleted: what it was before and what it is after. It
   * carries the role's key, names and permission keys, and who changed it, never who holds it.
   */
  roleChanged: 'access.role.changed.v2',
  /**
   * Someone gave a subject a role or took one away (docs/adr/0061): which, and who did it. Published
   * next to version 1 of the event, which also tells of changes nobody made this way, such as the
   * roles that go with a membership.
   */
  assignmentsChanged: 'access.assignments.changed.v2',
} as const;

/**
 * A role as it was or is: its key, its names by language and its permission keys, sorted by the
 * publisher. The key is called `name` because it was the role's only name until docs/adr/0060; an
 * event from before that has no `names`. Consumers were replaced before the publisher, since this
 * object is strict.
 */
const roleState = z.strictObject({
  name: z.string().regex(ROLE_KEY),
  names: z.record(z.string().regex(/^[a-z]{2}$/), z.string().min(1).max(63)).optional(),
  permissions: z.array(z.string().regex(PERMISSION_KEY)).min(1).max(MAX_ROLE_PERMISSIONS),
});

const roleId = z.uuid();
/** The user who made the change; absent in an event from before docs/adr/0061. */
const changedBy = subjectSchema.optional();

export const roleChangedV2Payload = z.discriminatedUnion('change', [
  z.strictObject({ roleId, change: z.literal('created'), after: roleState, changedBy }),
  z.strictObject({
    roleId,
    change: z.literal('updated'),
    before: roleState,
    after: roleState,
    changedBy,
  }),
  z.strictObject({ roleId, change: z.literal('deleted'), before: roleState, changedBy }),
]);

export const assignmentsChangedV2Payload = z.strictObject({
  change: z.enum(['given', 'taken']),
  /** Who holds the role now, or no longer. */
  subject: subjectSchema,
  /** The role as it was then; `roleId` for a role of the tenant, none for a system role. */
  role: z.strictObject({
    roleId: roleId.optional(),
    key: z.string().regex(ROLE_KEY),
    names: roleState.shape.names,
  }),
  /** Only for this resource; absent: the whole tenant. */
  resource: resourceRef.optional(),
  changedBy: subjectSchema,
});
