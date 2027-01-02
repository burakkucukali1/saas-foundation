// Use cases driven by the tenancy service's membership events (docs/adr/0015). They run inside the
// consumer's tenant transaction, which also records the event in the inbox, so each event is applied
// once. Memberships themselves live in the tenancy service; here they give and take away roles, and
// decide whether those count and what every member may do (docs/adr/0057, 0067).
import type { Assignment, Catalog, RoleRef } from '../domain/access.ts';
import { assignmentsChanged, membershipApplied, type OutgoingEvent } from './events.ts';
import { mayAssign, resolveGrants, type SubjectGrants } from './grants.ts';

/** Port: writes of one consumer transaction. The PostgreSQL adapter binds it to that transaction. */
export interface MembershipWriter {
  /**
   * Waits for the other changes of the tenant's roles, assignments and memberships, and keeps them
   * waiting until the transaction ends (docs/adr/0067). Every use case calls it first.
   */
  lockTenant(): Promise<void>;
  /**
   * Keeps whether the subject is a member, as of `version`; false when something newer is known.
   * Apart from advanceMembership: a removal that is only reserved has not happened yet, and a
   * confirmation takes no part in the order of the changes (docs/adr/0057).
   */
  recordMembership(subject: string, version: number, member: boolean): Promise<boolean>;
  /**
   * Records `version` as the subject's latest membership change in the tenant and ends a reserved
   * removal (docs/adr/0031); false when a change with this or a higher version was applied already
   * (the event is stale and changes nothing). A removal also applies at the version its
   * reservation recorded: the reservation is that same removal.
   */
  advanceMembership(
    subject: string,
    version: number,
    change: 'added' | 'removed',
  ): Promise<boolean>;
  /** Whether the subject is a member, and the assignments it holds in the tenant. */
  grantsOf(subject: string): Promise<SubjectGrants>;
  /**
   * The permissions of a role of the tenant, which stays until the transaction ends; undefined when
   * the tenant has no such role (any more).
   */
  rolePermissions(roleId: string): Promise<readonly string[] | undefined>;
  /** Adds the assignment; false when the subject has that role for that scope already. */
  addAssignmentIfMissing(assignment: Assignment): Promise<boolean>;
  /** Removes every assignment of the subject in the tenant; returns how many there were. */
  removeSubject(subject: string): Promise<number>;
  /** Writes the event to the outbox, in the same transaction. */
  publish(event: OutgoingEvent): Promise<void>;
}

export interface MembershipEvent {
  /** The tenancy event's id: the reply carries it, so the saga knows which request it answers. */
  readonly id: string;
  readonly correlationId: string;
}

/** The role an accepted invitation offered, and the member who offered it (docs/adr/0052). */
export interface InvitedGrant {
  readonly role: RoleRef;
  readonly grantedBy: string;
}

export interface MembershipUseCases {
  /**
   * Gives the system role, if the event names one, and answers with membership.applied. A role an
   * invitation offered is given only if the member who offered it may still give it now: between
   * the invitation and its acceptance they can lose their own role, and the role can change or go.
   * Otherwise the member joins without a role, as with an invitation that offers none. A stale
   * event (an older version than one applied) changes nothing and gets no answer: the provisioning
   * that waits for it has given up already, because a newer change can only come after it.
   */
  memberAdded(
    writer: MembershipWriter,
    member: {
      readonly subject: string;
      readonly version: number;
      readonly systemRole?: string | undefined;
      readonly grant?: InvitedGrant | undefined;
    },
    event: MembershipEvent,
  ): Promise<void>;
  /**
   * A member since before this service kept memberships: from now on it may do what every member
   * may, and what its roles allow. It changes no role, is not answered and not announced: a service that cached a "no" for
   * this member asks again when its cache forgets (seconds), and the audit trail would otherwise
   * hold a change for everyone that nobody made.
   */
  memberConfirmed(
    writer: MembershipWriter,
    member: { readonly subject: string; readonly version: number },
  ): Promise<void>;
  /**
   * Takes away everything the subject was given in the tenant. A member removed through the API
   * holds nothing by then: its removal was reserved first (docs/adr/0031), refused while it held
   * roles, and no role was given to it since. Without a reservation (a provisioning that failed and
   * is compensated) the last owner's role goes too: the tenancy service decided the subject is no
   * longer a member of a tenant that never became active. A stale event
   * changes nothing, so a removal never undoes a later addition.
   */
  memberRemoved(
    writer: MembershipWriter,
    member: { readonly subject: string; readonly version: number },
    event: MembershipEvent,
  ): Promise<void>;
}

export function membershipUseCases(dependencies: {
  readonly catalog: Catalog;
  readonly clock: () => Date;
  readonly newId: () => string;
}): MembershipUseCases {
  const { catalog, clock, newId } = dependencies;

  /** The invited role, if whoever offered it may give it now; undefined otherwise. */
  async function grantedRole(
    writer: MembershipWriter,
    grant: InvitedGrant,
  ): Promise<RoleRef | undefined> {
    const permissions =
      grant.role.kind === 'system'
        ? catalog.systemRolePermissions(grant.role.key)
        : await writer.rolePermissions(grant.role.roleId);
    if (permissions === undefined) return undefined;
    const grants = resolveGrants(await writer.grantsOf(grant.grantedBy), catalog);
    return mayAssign(grants, grant.role, permissions, { kind: 'tenant' }, catalog)
      ? grant.role
      : undefined;
  }

  return {
    async memberAdded(writer, member, event) {
      await writer.lockTenant();
      const now = clock();
      // What the subject may do changes with its membership, also without a role.
      let changed = await writer.recordMembership(member.subject, member.version, true);
      if (!(await writer.advanceMembership(member.subject, member.version, 'added'))) {
        if (changed) {
          await writer.publish(assignmentsChanged(member.subject, event.correlationId, now));
        }
        return;
      }
      const invited =
        member.grant === undefined ? undefined : await grantedRole(writer, member.grant);
      const roles: RoleRef[] = [
        ...(member.systemRole === undefined
          ? []
          : [{ kind: 'system', key: member.systemRole } as const]),
        ...(invited === undefined ? [] : [invited]),
      ];
      for (const role of roles) {
        const added = await writer.addAssignmentIfMissing({
          id: newId(),
          subject: member.subject,
          role,
          scope: { kind: 'tenant' },
          createdAt: now,
        });
        changed ||= added;
      }
      if (changed) {
        await writer.publish(assignmentsChanged(member.subject, event.correlationId, now));
      }
      await writer.publish(membershipApplied(member.subject, event.id, event.correlationId, now));
    },

    async memberConfirmed(writer, member) {
      await writer.lockTenant();
      await writer.recordMembership(member.subject, member.version, true);
    },

    async memberRemoved(writer, member, event) {
      await writer.lockTenant();
      const left = await writer.recordMembership(member.subject, member.version, false);
      const applied = await writer.advanceMembership(member.subject, member.version, 'removed');
      const removed = applied ? await writer.removeSubject(member.subject) : 0;
      if (left || removed > 0) {
        await writer.publish(assignmentsChanged(member.subject, event.correlationId, clock()));
      }
    },
  };
}
