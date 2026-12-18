// Presentation for events: maps the tenancy service's membership events (contract v1 in
// @workspace/contracts) to the use cases. The consumer (main.ts) runs each handler in the event's
// tenant transaction and checks that the tenancy broker user published it.
import { memberAddedPayload, memberRemovedPayload, TENANCY_EVENTS } from '@workspace/contracts';
import { eventHandler, type EventHandler, type HandlerContext } from '@workspace/messaging';
import type { MembershipUseCases, MembershipWriter } from '../../application/memberships.ts';

/** The consumer's name: queues `entitlement.tenancy-members…`. */
export const MEMBERSHIP_CONSUMER = 'tenancy-members';

export function membershipHandlers(
  memberships: MembershipUseCases,
  writerFor: (client: HandlerContext['client'], tenantId: string) => MembershipWriter,
): Readonly<Record<string, EventHandler>> {
  return {
    [TENANCY_EVENTS.memberAdded]: eventHandler(memberAddedPayload, async (event, { client }) => {
      const { subject, version } = event.payload;
      await memberships.memberAdded(
        writerFor(client, event.tenantId),
        { subject, version },
        event.correlationId,
      );
    }),
    [TENANCY_EVENTS.memberRemoved]: eventHandler(
      memberRemovedPayload,
      async (event, { client }) => {
        const { subject, version } = event.payload;
        await memberships.memberRemoved(
          writerFor(client, event.tenantId),
          { subject, version },
          event.correlationId,
        );
      },
    ),
  };
}
