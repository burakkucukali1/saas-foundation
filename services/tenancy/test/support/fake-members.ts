import { AccessUnavailableError, type AccessCheck, type AccessClient } from '@workspace/authz';
import { createHash } from 'node:crypto';
import type {
  AcceptResult,
  CreateResult,
  InvitationEmail,
  InvitationMailer,
  InvitationSecrets,
  InvitationStore,
} from '../../src/application/invitations.ts';
import {
  MemberHoldsRolesError,
  MembersUnavailableError,
  type Member,
  type MemberChecks,
  type MemberDirectory,
  type MemberProfile,
  type MemberStore,
} from '../../src/application/members.ts';
import {
  INVITATION_BUDGET_WINDOW_MS,
  INVITATIONS_PER_DAY,
  type InvitedRole,
  type PendingInvitation,
} from '../../src/domain/invitation.ts';
import type { Tenant } from '../../src/domain/tenant.ts';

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
  /** Who removed the member. */
  readonly removedBy?: string;
  /** The version a removal event carries: the one its removal was reserved at. */
  readonly version?: number;
  /** The role the accepted invitation offered, and who offered it. */
  readonly grant?: InvitedGrant;
}

export interface InvitedGrant {
  readonly role: InvitedRole;
  readonly grantedBy: string;
}

export type InMemoryMemberStore = MemberStore & {
  readonly events: RecordedEvent[];
  /** Tenants that exist but are not active (still being provisioned). */
  readonly inactive: Set<string>;
  /** Makes a membership with its event, as accepting an invitation does; false for a member. */
  join(tenantId: string, member: Member, correlationId: string, grant?: InvitedGrant): boolean;
  count(tenantId: string): number;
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
    join(tenantId, member, correlationId, grant) {
      const current = members.get(tenantId) ?? [];
      if (current.some((each) => each.subject === member.subject)) return false;
      members.set(tenantId, [...current, member]);
      events.push({
        type: 'added',
        tenantId,
        subject: member.subject,
        correlationId,
        ...(grant === undefined ? {} : { grant }),
      });
      return true;
    },
    count(tenantId) {
      return (members.get(tenantId) ?? []).length;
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
    remove(tenantId, subject, removedBy, reserved, correlationId) {
      const current = members.get(tenantId) ?? [];
      if (!current.some((each) => each.subject === subject)) return Promise.resolve(false);
      members.set(
        tenantId,
        current.filter((each) => each.subject !== subject),
      );
      events.push({
        type: 'removed',
        tenantId,
        subject,
        removedBy,
        correlationId,
        version: reserved,
      });
      return Promise.resolve(true);
    },
  };
}

export interface RecordedInvitationEvent {
  readonly type: 'invitation.created' | 'invitation.accepted' | 'invitation.revoked';
  readonly tenantId: string;
  readonly invitationId: string;
  readonly by: string;
  readonly reason?: string;
}

interface StoredInvitation extends PendingInvitation {
  readonly tenantId: string;
  readonly tokenHash: string;
  accepted: boolean;
  revoked: boolean;
}

export type InMemoryInvitationStore = InvitationStore & {
  readonly events: RecordedInvitationEvent[];
  readonly invitations: StoredInvitation[];
};

/**
 * The invitation store in memory, with the same results as the PostgreSQL one. Members join the
 * member store given, and the tenants it knows are those of `tenants`.
 */
export function inMemoryInvitationStore(
  members: InMemoryMemberStore,
  tenants: readonly Tenant[],
): InMemoryInvitationStore {
  const invitations: StoredInvitation[] = [];
  const events: RecordedInvitationEvent[] = [];
  let next = 0;
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
  const open = (each: StoredInvitation, now: Date) =>
    !each.accepted && !each.revoked && each.expiresAt > now;
  const active = (tenantId: string) =>
    members.inactive.has(tenantId) ? undefined : tenants.find((each) => each.id === tenantId);
  return {
    events,
    invitations,
    list(tenantId, now) {
      return Promise.resolve(
        invitations
          .filter((each) => each.tenantId === tenantId && open(each, now))
          .toReversed()
          .map(({ id, email, invitedBy, createdAt, expiresAt, role }) => ({
            id,
            email,
            invitedBy,
            createdAt,
            expiresAt,
            ...(role === undefined ? {} : { role }),
          })),
      );
    },
    create(tenantId, invitation, limit, _correlationId, replaces): Promise<CreateResult> {
      const tenant = active(tenantId);
      if (tenant === undefined) return Promise.resolve({ status: 'inactive' });
      const openNow = invitations.filter(
        (each) => each.tenantId === tenantId && open(each, invitation.createdAt),
      );
      const replaced = openNow.find((each) => each.id === replaces);
      if (replaces !== undefined && replaced === undefined) {
        return Promise.resolve({ status: 'gone' });
      }
      const pending = openNow.filter((each) => each !== replaced);
      if (pending.some((each) => each.email === invitation.email)) {
        return Promise.resolve({ status: 'invited' });
      }
      if (limit !== null && members.count(tenantId) + pending.length >= limit) {
        return Promise.resolve({ status: 'limit' });
      }
      const since = invitation.createdAt.getTime() - INVITATION_BUDGET_WINDOW_MS;
      const made = invitations.filter(
        (each) => each.tenantId === tenantId && each.createdAt.getTime() > since,
      );
      if (made.length >= INVITATIONS_PER_DAY) return Promise.resolve({ status: 'budget' });
      if (replaced !== undefined) {
        replaced.revoked = true;
        events.push({
          type: 'invitation.revoked',
          tenantId,
          invitationId: replaced.id,
          by: invitation.invitedBy,
          reason: 'withdrawn',
        });
      }
      next += 1;
      const id = `0e0e0e0e-0000-4000-8000-${String(next).padStart(12, '0')}`;
      invitations.push({
        tenantId,
        id,
        email: invitation.email,
        invitedBy: invitation.invitedBy,
        createdAt: invitation.createdAt,
        expiresAt: invitation.expiresAt,
        ...(invitation.role === undefined ? {} : { role: invitation.role }),
        tokenHash: hex(invitation.tokenHash),
        accepted: false,
        revoked: false,
      });
      events.push({
        type: 'invitation.created',
        tenantId,
        invitationId: id,
        by: invitation.invitedBy,
      });
      return Promise.resolve({ status: 'created', id, tenantName: tenant.name });
    },
    revoke(tenantId, id, by, reason, _correlationId, at) {
      const found = invitations.find(
        (each) => each.tenantId === tenantId && each.id === id && open(each, at),
      );
      if (found === undefined) return Promise.resolve(false);
      found.revoked = true;
      events.push({ type: 'invitation.revoked', tenantId, invitationId: id, by, reason });
      return Promise.resolve(true);
    },
    accept(tenantId, tokenHash, acceptor, correlationId, at): Promise<AcceptResult> {
      const tenant = active(tenantId);
      const found = invitations.find(
        (each) => each.tenantId === tenantId && each.tokenHash === hex(tokenHash) && open(each, at),
      );
      if (tenant === undefined || found === undefined)
        return Promise.resolve({ status: 'invalid' });
      if (found.email !== acceptor.email) return Promise.resolve({ status: 'other-address' });
      found.accepted = true;
      const joined = members.join(
        tenantId,
        { subject: acceptor.subject, since: at },
        correlationId,
        found.role === undefined ? undefined : { role: found.role, grantedBy: found.invitedBy },
      );
      events.push({
        type: 'invitation.accepted',
        tenantId,
        invitationId: found.id,
        by: acceptor.subject,
      });
      return Promise.resolve({ status: joined ? 'accepted' : 'member', tenant });
    },
  };
}

/** Predictable secrets: `secret-1`, `secret-2`, … padded to a token's 43 characters. */
export function countingSecrets(): InvitationSecrets {
  let next = 0;
  return {
    create() {
      next += 1;
      return `fictional-secret-${String(next)}`.padEnd(43, 'x');
    },
    hash(secret) {
      return createHash('sha256').update(secret).digest();
    },
  };
}

/** The notification service's mailer: keeps what it was given; `fail` makes the next sends throw. */
export function recordingMailer(): InvitationMailer & {
  readonly sent: { tenantId: string; email: InvitationEmail }[];
  fail: boolean;
} {
  const mailer = {
    sent: [] as { tenantId: string; email: InvitationEmail }[],
    fail: false,
    send(tenantId: string, email: InvitationEmail): Promise<void> {
      if (mailer.fail) return Promise.reject(new MembersUnavailableError('fictional mail outage'));
      mailer.sent.push({ tenantId, email });
      return Promise.resolve();
    },
  };
  return mailer;
}

/**
 * The identity provider's directory with these users; a subject not among them has no entry.
 * Records who was asked about.
 */
export function fakeDirectory(
  profiles: Readonly<Record<string, MemberProfile>> = {},
): MemberDirectory & { readonly asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    profilesOf: (subjects) => {
      asked.push(...subjects);
      return Promise.resolve(
        new Map(Object.entries(profiles).filter(([subject]) => subjects.includes(subject))),
      );
    },
  };
}

/**
 * What the other services say, set per test; records the questions it was given and the caller's
 * token where one is sent (the removal is asked as the service itself, docs/adr/0034).
 */
export function fakeMemberChecks(answers: {
  limit?: number | null | Error;
  /** Why the inviter may not give the role; absent: they may. */
  role?: Error;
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
    mayGiveRole(token, tenantId, role) {
      asked.push({ token, what: `role ${tenantId} ${JSON.stringify(role)}` });
      return answers.role === undefined ? Promise.resolve() : Promise.reject(answers.role);
    },
    beginRemoval(tenantId, subject, version) {
      asked.push({ what: `removal ${tenantId} ${subject} ${String(version)}` });
      const { holdsRoles = false } = answers;
      if (holdsRoles instanceof Error) return Promise.reject(holdsRoles);
      return holdsRoles ? Promise.reject(new MemberHoldsRolesError()) : Promise.resolve();
    },
  };
}
