// Use cases driven by the tenancy service's membership events (docs/adr/0015). They run inside the
// consumer's tenant transaction, which also records the event in the inbox, so each event is applied
// once. Memberships themselves live in the tenancy service; here they only give and take away roles.
import type { Assignment } from '../domain/access.ts';
import { assignmentsChanged, membershipApplied, type OutgoingEvent } from './events.ts';

/** Port: writes of one consumer transaction. The PostgreSQL adapter binds it to that transaction. */
export interface MembershipWriter {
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
  /** Gives the system role, if the event names one, and always answers with membership.applied. */
  memberAdded(
    writer: MembershipWriter,
    member: { readonly subject: string; readonly systemRole?: string | undefined },
    event: MembershipEvent,
  ): Promise<void>;
  /**
   * Takes away everything the subject was given in the tenant. Also the last owner's role: the
   * tenancy service decided the subject is no longer a member (for example, a provisioning that
   * failed and is compensated), and that wins over the rule that guards API callers.
   */
  memberRemoved(
    writer: MembershipWriter,
    member: { readonly subject: string },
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
      const removed = await writer.removeSubject(member.subject);
      if (removed > 0) {
        await writer.publish(assignmentsChanged(member.subject, event.correlationId, clock()));
      }
    },
  };
}
