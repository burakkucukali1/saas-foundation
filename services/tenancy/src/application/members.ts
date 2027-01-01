// Application layer: a tenant's members (docs/adr/0024). The tenancy service owns memberships; the
// access service owns roles, and the entitlement service the plan's limits. A member joins by
// accepting an invitation (application/invitations.ts, docs/adr/0035), and is
// removed only once it holds none in the access service, so the access service's protections (the
// last owner, no escalation) are never bypassed by a membership change. The access service
// reserves the removal first and gives the subject no role from then on (docs/adr/0031), so that
// holds under concurrency.

import type { InvitedRole } from '../domain/invitation.ts';

/** A member of a tenant: a user's subject (Keycloak's `sub`), and since when. */
export interface Member {
  readonly subject: string;
  readonly since: Date;
}

/** What the identity provider knows of a user, as far as other members of the tenant may see it. */
export interface MemberProfile {
  readonly name?: string;
  readonly email?: string;
}

/** A member with their name and address, where the directory gave them. */
export interface ListedMember extends Member, MemberProfile {}

/**
 * Port: names and addresses of users, from the identity provider (docs/adr/0052). Never stored
 * here: Keycloak owns them. It answers within its own time limit and never throws; a subject it
 * could not tell about is missing from the answer, and the list still shows the member.
 */
export interface MemberDirectory {
  profilesOf(subjects: readonly string[]): Promise<ReadonlyMap<string, MemberProfile>>;
}

/** Port: the tenant's memberships, and the membership events, in one transaction each. */
export interface MemberStore {
  /** The tenant's members, oldest first. */
  list(tenantId: string): Promise<Member[]>;
  /** Whether the subject is a member of the tenant. */
  has(tenantId: string, subject: string): Promise<boolean>;
  /** The next membership event version (one sequence for every membership event). */
  nextVersion(tenantId: string): Promise<number>;
  /**
   * Removes the member and writes `tenancy.member.removed.v1` with `version`, the one its
   * removal was reserved at, and who removed it; false when it was none.
   */
  remove(
    tenantId: string,
    subject: string,
    removedBy: string,
    version: number,
    correlationId: string,
    at: Date,
  ): Promise<boolean>;
}

/**
 * Port: what the other services say. The plan's limit is asked with the caller's own token, so
 * that the entitlement service applies its own permission checks; the removal is reserved with
 * this service's own identity (docs/adr/0034). Throws MembersUnavailableError when a service gives
 * no answer, and MembersForbiddenError when it refuses the caller.
 */
export interface MemberChecks {
  /** The plan's limit of the `members` meter; null when the plan sets none. */
  memberLimit(token: string, tenantId: string): Promise<number | null>;
  /**
   * Resolves when the caller may give the role tenant-wide, by the access service's own rules
   * (docs/adr/0052). Throws RoleNotAllowedError when it may not, RoleNotFoundError when the tenant
   * has no such role.
   */
  mayGiveRole(token: string, tenantId: string, role: InvitedRole): Promise<void>;
  /**
   * Reserves the subject's removal in the access service at membership `version`
   * (docs/adr/0031): from then on it gives the subject no role. Throws MemberHoldsRolesError while
   * the subject holds any role there. Asked as this service, not as the caller: the caller's
   * permission to remove members was checked before (tenancy.members.manage).
   */
  beginRemoval(tenantId: string, subject: string, version: number): Promise<void>;
}

/** The plan's member limit is reached by the members and the open invitations (409). */
export class MemberLimitError extends Error {
  constructor() {
    super("The tenant's plan allows no more members.");
    this.name = 'MemberLimitError';
  }
}

/** The caller may not give the role they offer: they hold less themselves (403). */
export class RoleNotAllowedError extends Error {
  constructor() {
    super('You may not give this role: it allows more than you may do, or you may give none.');
    this.name = 'RoleNotAllowedError';
  }
}

/** The tenant has no such role (any more) (409). */
export class RoleNotFoundError extends Error {
  constructor() {
    super('The tenant has no such role.');
    this.name = 'RoleNotFoundError';
  }
}

/** The member still holds roles: they are taken away first, under the access service's rules (409). */
export class MemberHoldsRolesError extends Error {
  constructor() {
    super('The member still holds roles in the tenant; take them away first.');
    this.name = 'MemberHoldsRolesError';
  }
}

/** The subject is not a member of the tenant (404). */
export class MemberNotFoundError extends Error {
  constructor() {
    super('No such member.');
    this.name = 'MemberNotFoundError';
  }
}

/** Another service refused the caller what this operation needs from it (403). */
export class MembersForbiddenError extends Error {
  constructor(what: string) {
    super(`Not allowed: ${what}.`);
    this.name = 'MembersForbiddenError';
  }
}

/** Another service gave no answer: fail closed (503). */
export class MembersUnavailableError extends Error {
  constructor(reason: string, cause?: unknown) {
    super(`A service gave no answer: ${reason}`, { cause });
    this.name = 'MembersUnavailableError';
  }
}

/** The declared return type of memberUseCases, not a port: there is one implementation. */
export interface MemberUseCases {
  /**
   * The members, oldest first, with their names and addresses where the directory gives them. For
   * members only: the access service hears of a removal a moment later, or much later after an
   * outage, and until then still lets the removed person read (docs/adr/0057).
   */
  list(tenantId: string, caller: string): Promise<ListedMember[]>;
  remove(tenantId: string, subject: string, caller: string, correlationId: string): Promise<void>;
}

// The caller's permission for each operation (tenancy.members.read or .manage) is checked before
// these run, by the access service's decision (authorizeOperations).
export function memberUseCases(dependencies: {
  readonly store: MemberStore;
  readonly checks: Pick<MemberChecks, 'beginRemoval'>;
  readonly directory: MemberDirectory;
  readonly clock: () => Date;
}): MemberUseCases {
  const { store, checks, directory, clock } = dependencies;
  return {
    async list(tenantId, caller) {
      const members = await store.list(tenantId);
      if (!members.some((member) => member.subject === caller)) {
        throw new MembersForbiddenError('only members see the members');
      }
      const profiles = await directory.profilesOf(members.map((member) => member.subject));
      return members.map((member) => ({ ...profiles.get(member.subject), ...member }));
    },

    async remove(tenantId, subject, caller, correlationId) {
      if (!(await store.has(tenantId, subject))) throw new MemberNotFoundError();
      // Reserved in the access service at the version of the removal's event, which then ends the
      // reservation: a role given meanwhile is refused there, so the event takes nothing away.
      const version = await store.nextVersion(tenantId);
      await checks.beginRemoval(tenantId, subject, version);
      if (!(await store.remove(tenantId, subject, caller, version, correlationId, clock()))) {
        throw new MemberNotFoundError();
      }
    },
  };
}
