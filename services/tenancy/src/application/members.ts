// Application layer: a tenant's members (docs/adr/0024). The tenancy service owns memberships; the
// access service owns roles, and the entitlement service the plan's limits. A member is added
// without a role (the caller gives one through the access service, under its rules) and removed
// only once it holds none there, so the access service's protections (the last owner, no
// escalation) are never bypassed by a membership change. The access service reserves the removal
// first and gives the subject no role from then on (docs/adr/0031), so that holds under concurrency.
import { TenantAccessDeniedError } from './tenants.ts';

/** A member of a tenant: a user's subject (Keycloak's `sub`), and since when. */
export interface Member {
  readonly subject: string;
  readonly since: Date;
}

export type AddResult = 'added' | 'exists' | 'limit' | 'inactive';

/** Port: the tenant's memberships, and the membership events, in one transaction each. */
export interface MemberStore {
  /** The tenant's members, oldest first. */
  list(tenantId: string): Promise<Member[]>;
  /**
   * Adds the member and writes `tenancy.member.added.v1` (without a system role) to the outbox,
   * unless the tenant has `limit` members or more ('limit'; null means no limit) or the subject is
   * a member already ('exists'), or the tenant is not active ('inactive': still being provisioned,
   * or failed). The count and the insert run under the tenant row's lock, so two
   * additions at once cannot both pass the limit.
   */
  add(
    tenantId: string,
    member: Member,
    limit: number | null,
    correlationId: string,
  ): Promise<AddResult>;
  /** Whether the subject is a member of the tenant. */
  has(tenantId: string, subject: string): Promise<boolean>;
  /** The next membership event version (one sequence for every membership event). */
  nextVersion(tenantId: string): Promise<number>;
  /**
   * Removes the member and writes `tenancy.member.removed.v1` with `version`, the one its
   * removal was reserved at; false when it was none.
   */
  remove(
    tenantId: string,
    subject: string,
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
   * Reserves the subject's removal in the access service at membership `version`
   * (docs/adr/0031): from then on it gives the subject no role. Throws MemberHoldsRolesError while
   * the subject holds any role there. Asked as this service, not as the caller: the caller's
   * permission to remove members was checked before (tenancy.members.manage).
   */
  beginRemoval(tenantId: string, subject: string, version: number): Promise<void>;
}

/** The subject is a member already (409). */
export class MemberExistsError extends Error {
  constructor() {
    super('The user is a member of the tenant already.');
    this.name = 'MemberExistsError';
  }
}

/** The plan's member limit is reached (409). */
export class MemberLimitError extends Error {
  constructor() {
    super("The tenant's plan allows no more members.");
    this.name = 'MemberLimitError';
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
  list(tenantId: string): Promise<Member[]>;
  /** `token` is the caller's verified access token, forwarded to the services asked. */
  add(token: string, tenantId: string, subject: string, correlationId: string): Promise<Member>;
  remove(tenantId: string, subject: string, correlationId: string): Promise<void>;
}

// The caller's permission for each operation (tenancy.members.read or .manage) is checked before
// these run, by the access service's decision (authorizeOperations).
export function memberUseCases(dependencies: {
  readonly store: MemberStore;
  readonly checks: MemberChecks;
  readonly clock: () => Date;
}): MemberUseCases {
  const { store, checks, clock } = dependencies;
  return {
    list(tenantId) {
      return store.list(tenantId);
    },

    async add(token, tenantId, subject, correlationId) {
      const limit = await checks.memberLimit(token, tenantId);
      const member: Member = { subject, since: clock() };
      const result = await store.add(tenantId, member, limit, correlationId);
      if (result === 'exists') throw new MemberExistsError();
      if (result === 'limit') throw new MemberLimitError();
      // As for a tenant the caller is no member of: the answer does not tell which tenants exist.
      if (result === 'inactive') throw new TenantAccessDeniedError();
      return member;
    },

    async remove(tenantId, subject, correlationId) {
      if (!(await store.has(tenantId, subject))) throw new MemberNotFoundError();
      // Reserved in the access service at the version of the removal's event, which then ends the
      // reservation: a role given meanwhile is refused there, so the event takes nothing away.
      const version = await store.nextVersion(tenantId);
      await checks.beginRemoval(tenantId, subject, version);
      if (!(await store.remove(tenantId, subject, version, correlationId, clock()))) {
        throw new MemberNotFoundError();
      }
    },
  };
}
