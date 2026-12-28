// Use cases driven by the tenancy service's membership events (docs/adr/0015, 0019): they keep the
// members gauge. They run inside the consumer's transaction, which also records the event in the
// inbox, so each event is applied once. Memberships themselves live in the tenancy service; here
// only their count, and the version of each subject's last change, so that a late event changes
// nothing.
import { planOf } from '../domain/catalog.ts';
import { gaugeReachedLimit } from '../domain/usage.ts';
import { limitReached, type OutgoingEvent } from './events.ts';

/** Port: writes of one consumer transaction. The PostgreSQL adapter binds it to that transaction. */
export interface MembershipWriter {
  /**
   * Locks the tenant for the rest of the transaction, so membership events of one tenant are
   * counted one after another, and returns its plan key and member count.
   */
  lockTenant(): Promise<{ readonly planKey: string | undefined; readonly members: number }>;
  /**
   * Records the subject as a member (or not) at `version`. `applied` is false when a change with
   * this or a higher version was applied already (the event is stale and changes nothing);
   * `wasMember` is the subject's state before.
   */
  applyMembership(
    subject: string,
    version: number,
    member: boolean,
  ): Promise<{ readonly applied: boolean; readonly wasMember: boolean }>;
  /**
   * Adds `delta` (+1 or -1) to the stored member count and returns the new count. A delta, not a
   * recount: the tenant lock serializes the tenant's events, so the count stays exact without
   * reading every membership row on every event.
   */
  addMembers(delta: number): Promise<number>;
  /** Writes the event to the outbox, in the same transaction. */
  publish(event: OutgoingEvent): Promise<void>;
}

export interface MembershipChange {
  readonly subject: string;
  readonly version: number;
}

export interface MembershipUseCases {
  /** Publishes `entitlement.limit.reached.v1` when this member brings the count to the limit. */
  memberAdded(
    writer: MembershipWriter,
    change: MembershipChange,
    correlationId: string,
  ): Promise<void>;
  memberRemoved(
    writer: MembershipWriter,
    change: MembershipChange,
    correlationId: string,
  ): Promise<void>;
}

export function membershipUseCases(dependencies: {
  readonly clock: () => Date;
}): MembershipUseCases {
  async function apply(
    writer: MembershipWriter,
    change: MembershipChange,
    member: boolean,
    correlationId: string,
  ): Promise<void> {
    const before = await writer.lockTenant();
    const { applied, wasMember } = await writer.applyMembership(
      change.subject,
      change.version,
      member,
    );
    // A stale event, or one that repeats the subject's state (a later version of the same state).
    if (!applied || wasMember === member) return;
    const members = await writer.addMembers(member ? 1 : -1);
    // The tenancy service asks for the limit before it invites a member (docs/adr/0024, 0035), but the
    // gauge can still go past it (a plan changed to a smaller one, the provisioned owner): it reports, and
    // consumers of the event decide what that means.
    const limit = planOf(before.planKey).limits.members;
    if (limit !== null && gaugeReachedLimit(before.members, members, limit)) {
      await writer.publish(
        limitReached(
          { meter: 'members', limit, used: members },
          correlationId,
          dependencies.clock(),
        ),
      );
    }
  }
  return {
    memberAdded: (writer, change, correlationId) => apply(writer, change, true, correlationId),
    memberRemoved: (writer, change, correlationId) => apply(writer, change, false, correlationId),
  };
}
