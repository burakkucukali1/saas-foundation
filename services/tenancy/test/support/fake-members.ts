import { AccessUnavailableError, type AccessCheck, type AccessClient } from '@workspace/authz';
import {
  MemberHoldsRolesError,
  type AddResult,
  type Member,
  type MemberChecks,
  type MemberStore,
} from '../../src/application/members.ts';

// Stand-ins for the member API's collaborators. The PostgreSQL store is covered in
// test-integration/, the HTTP checks in test/member-checks.test.ts.

/** The access service's answer for one check; throwing means it gave none. */
export type Policy = (check: AccessCheck) => boolean;

/** Stands in for the access service's decisions: answers with `policy`, records every check. */
export function fakeAccessClient(
  policy: Policy,
): AccessClient & { readonly checks: AccessCheck[] } {
  const checks: AccessCheck[] = [];
  return {
    checks,
    isAllowed(check) {
      checks.push(check);
      try {
        return Promise.resolve(policy(check));
      } catch (error) {
        return Promise.reject(new AccessUnavailableError('fake outage', error));
      }
    },
    forgetSubject: () => undefined,
    forgetTenant: () => undefined,
    forgetAll: () => undefined,
    size: 0,
  };
}

export interface RecordedEvent {
  readonly type: 'added' | 'removed';
  readonly tenantId: string;
  readonly subject: string;
  readonly correlationId: string;
  /** The version a removal event carries: the one its removal was reserved at. */
  readonly version?: number;
}

export type InMemoryMemberStore = MemberStore & {
  readonly events: RecordedEvent[];
  /** Tenants that exist but are not active (still being provisioned). */
  readonly inactive: Set<string>;
};

/** The member store in memory, with the same results as the PostgreSQL one. */
export function inMemoryMemberStore(
  initial: readonly { tenantId: string; subject: string; since: Date }[] = [],
): InMemoryMemberStore {
  const members = new Map<string, Member[]>();
  for (const { tenantId, subject, since } of initial) {
    members.set(tenantId, [...(members.get(tenantId) ?? []), { subject, since }]);
  }
  const events: RecordedEvent[] = [];
  const inactive = new Set<string>();
  let version = 0;
  return {
    events,
    inactive,
    list(tenantId) {
      return Promise.resolve([...(members.get(tenantId) ?? [])]);
    },
    add(tenantId, member, limit, correlationId): Promise<AddResult> {
      if (inactive.has(tenantId)) return Promise.resolve('inactive');
      const current = members.get(tenantId) ?? [];
      if (limit !== null && current.length >= limit) return Promise.resolve('limit');
      if (current.some((each) => each.subject === member.subject)) {
        return Promise.resolve('exists');
      }
      members.set(tenantId, [...current, member]);
      events.push({ type: 'added', tenantId, subject: member.subject, correlationId });
      return Promise.resolve('added');
    },
    has(tenantId, subject) {
      return Promise.resolve(
        (members.get(tenantId) ?? []).some((each) => each.subject === subject),
      );
    },
    nextVersion() {
      version += 1;
      return Promise.resolve(version);
    },
    remove(tenantId, subject, reserved, correlationId) {
      const current = members.get(tenantId) ?? [];
      if (!current.some((each) => each.subject === subject)) return Promise.resolve(false);
      members.set(
        tenantId,
        current.filter((each) => each.subject !== subject),
      );
      events.push({ type: 'removed', tenantId, subject, correlationId, version: reserved });
      return Promise.resolve(true);
    },
  };
}

/**
 * What the other services say, set per test; records the questions it was given and the caller's
 * token where one is sent (the removal is asked as the service itself, docs/adr/0034).
 */
export function fakeMemberChecks(answers: {
  limit?: number | null | Error;
  holdsRoles?: boolean | Error;
}): MemberChecks & { readonly asked: { token?: string; what: string }[] } {
  const asked: { token?: string; what: string }[] = [];
  return {
    asked,
    memberLimit(token, tenantId) {
      asked.push({ token, what: `limit ${tenantId}` });
      const { limit = null } = answers;
      return limit instanceof Error ? Promise.reject(limit) : Promise.resolve(limit);
    },
    beginRemoval(tenantId, subject, version) {
      asked.push({ what: `removal ${tenantId} ${subject} ${String(version)}` });
      const { holdsRoles = false } = answers;
      if (holdsRoles instanceof Error) return Promise.reject(holdsRoles);
      return holdsRoles ? Promise.reject(new MemberHoldsRolesError()) : Promise.resolve();
    },
  };
}
