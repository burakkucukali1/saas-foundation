// Presentation for events: maps the tenancy service's membership events (contract v1 in
// @workspace/contracts) to the use cases. The consumer (main.ts) runs each handler in the event's
// tenant transaction and checks that the tenancy broker user published it.
import {
  memberAddedPayload,
  memberConfirmedPayload,
  memberRemovedPayload,
  TENANCY_EVENTS,
} from '@workspace/contracts';
import { eventHandler, type EventHandler, type HandlerContext } from '@workspace/messaging';
import type { MembershipUseCases, MembershipWriter } from '../../application/memberships.ts';

/** The consumer's name: queues `access.tenancy-members…`. */
export const MEMBERSHIP_CONSUMER = 'tenancy-members';

export function membershipHandlers(
  memberships: MembershipUseCases,
  writerFor: (client: HandlerContext['client'], tenantId: string) => MembershipWriter,
): Readonly<Record<string, EventHandler>> {
  return {
    [TENANCY_EVENTS.memberAdded]: eventHandler(memberAddedPayload, async (event, { client }) => {
      await memberships.memberAdded(writerFor(client, event.tenantId), event.payload, event);
    }),
    [TENANCY_EVENTS.memberConfirmed]: eventHandler(
      memberConfirmedPayload,
      async (event, { client }) => {
        await memberships.memberConfirmed(writerFor(client, event.tenantId), event.payload);
      },
    ),
    [TENANCY_EVENTS.memberRemoved]: eventHandler(
      memberRemovedPayload,
      async (event, { client }) => {
        await memberships.memberRemoved(writerFor(client, event.tenantId), event.payload, event);
      },
    ),
  };
}
