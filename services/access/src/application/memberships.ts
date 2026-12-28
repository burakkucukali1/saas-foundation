// Use cases driven by the tenancy service's membership events (docs/adr/0015). They run inside the
// consumer's tenant transaction, which also records the event in the inbox, so each event is applied
// once. Memberships themselves live in the tenancy service; here they only give and take away roles.
import type { Assignment } from '../domain/access.ts';
import { assignmentsChanged, membershipApplied, type OutgoingEvent } from './events.ts';

/** Port: writes of one consumer transaction. The PostgreSQL adapter binds it to that transaction. */
export interface MembershipWriter {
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

export interface MembershipUseCases {
  /**
   * Gives the system role, if the event names one, and answers with membership.applied. A stale
   * event (an older version than one applied) changes nothing and gets no answer: the provisioning
   * that waits for it has given up already, because a newer change can only come after it.
   */
  memberAdded(
    writer: MembershipWriter,
    member: {
      readonly subject: string;
      readonly version: number;
      readonly systemRole?: string | undefined;
    },
    event: MembershipEvent,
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
  readonly clock: () => Date;
  readonly newId: () => string;
}): MembershipUseCases {
  const { clock, newId } = dependencies;
  return {
    async memberAdded(writer, member, event) {
      if (!(await writer.advanceMembership(member.subject, member.version, 'added'))) return;
      const now = clock();
      if (member.systemRole !== undefined) {
        const added = await writer.addAssignmentIfMissing({
          id: newId(),
          subject: member.subject,
          role: { kind: 'system', key: member.systemRole },
          scope: { kind: 'tenant' },
          createdAt: now,
        });
        if (added)
          await writer.publish(assignmentsChanged(member.subject, event.correlationId, now));
      }
      await writer.publish(membershipApplied(member.subject, event.id, event.correlationId, now));
    },

    async memberRemoved(writer, member, event) {
      if (!(await writer.advanceMembership(member.subject, member.version, 'removed'))) return;
      const removed = await writer.removeSubject(member.subject);
      if (removed > 0) {
        await writer.publish(assignmentsChanged(member.subject, event.correlationId, clock()));
      }
    },
  };
}
