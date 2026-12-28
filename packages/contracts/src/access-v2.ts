// Version 2 of the access service's role event (docs/adr/0036), published next to version 1
// (access-v1.ts), which stays as it is: v1 tells services to forget cached decisions, v2 says what a
// role was before and after a change, for the audit trail. A change that is not backwards compatible
// is a new version next to this one, never an edit of it.
import { z } from 'zod';
import { PERMISSION_KEY } from './permissions.ts';

/** A tenant role's name: lowercase letters, digits and inner hyphens, 1 to 63 characters. */
const ROLE_NAME = /^[a-z][a-z0-9-]{0,62}$/;

/** The most permissions one tenant role holds. */
const MAX_ROLE_PERMISSIONS = 200;

/**
 * Events of version 2 of the access service. A catalog of its own: the decision caches bind every
 * type of ACCESS_EVENTS, and this one changes no decision of its own.
 */
export const ACCESS_EVENTS_V2 = {
  /**
   * A tenant role was created, changed or deleted: what it was before and what it is after. It
   * carries the role's name and permission keys only, never who holds it.
   */
  roleChanged: 'access.role.changed.v2',
} as const;

/** A role as it was or is: its name and its permission keys, sorted by the publisher. */
const roleState = z.strictObject({
  name: z.string().regex(ROLE_NAME),
  permissions: z.array(z.string().regex(PERMISSION_KEY)).min(1).max(MAX_ROLE_PERMISSIONS),
});

const roleId = z.uuid();

export const roleChangedV2Payload = z.discriminatedUnion('change', [
  z.strictObject({ roleId, change: z.literal('created'), after: roleState }),
  z.strictObject({ roleId, change: z.literal('updated'), before: roleState, after: roleState }),
  z.strictObject({ roleId, change: z.literal('deleted'), before: roleState }),
]);
