// Presentation for events: the events the notification service acts on, each parsed with its
// contract version (@workspace/contracts). The consumer (main.ts) runs each handler in the event's
// tenant transaction, after checking that the service the type names published it (docs/adr/0012).
// A payload that does not match its contract goes to the dead-letter queue.
import {
  ENTITLEMENT_EVENTS,
  limitReachedPayload,
  memberAddedPayload,
  memberRemovedPayload,
  planChangedPayload,
  TENANCY_EVENTS,
} from '@workspace/contracts';
import { eventHandler, type EventHandler, type HandlerContext } from '@workspace/messaging';
import type { NotificationInbox, NotificationUseCases } from '../../application/notifications.ts';

/** The consumer's name: queues `notification.events…`. */
export const NOTIFICATION_CONSUMER = 'events';

export type Inboxes = (client: HandlerContext['client'], tenantId: string) => NotificationInbox;

export function notificationHandlers(
  notifications: NotificationUseCases,
  inboxFor: Inboxes,
): Readonly<Record<string, EventHandler>> {
  return {
    [ENTITLEMENT_EVENTS.planChanged]: eventHandler(
      planChangedPayload,
      async (event, { client, logger }) => {
        const outcome = await notifications.notify(inboxFor(client, event.tenantId), {
          // PostgreSQL returns uuids in lowercase; the notification's id is the stored one.
          id: event.id.toLowerCase(),
          kind: 'plan-changed',
          params: { plan: event.payload.plan, previousPlan: event.payload.previousPlan },
          occurredAt: new Date(event.occurredAt),
        });
        if (outcome === 'duplicate') logger.info('notification already stored');
      },
    ),
    [ENTITLEMENT_EVENTS.limitReached]: eventHandler(
      limitReachedPayload,
      async (event, { client, logger }) => {
        const outcome = await notifications.notify(inboxFor(client, event.tenantId), {
          id: event.id.toLowerCase(),
          kind: 'limit-reached',
          params: { meter: event.payload.meter, limit: event.payload.limit },
          occurredAt: new Date(event.occurredAt),
        });
        if (outcome === 'duplicate') logger.info('notification already stored');
      },
    ),
    // Membership is ordered by the tenancy service's versions, not by clocks (docs/adr/0015): a
    // member who left gets no more emails of the tenant and cannot subscribe again until a later
    // member.added; a late event changes nothing.
    [TENANCY_EVENTS.memberAdded]: eventHandler(memberAddedPayload, async (event, { client }) => {
      await notifications.memberAdded(
        inboxFor(client, event.tenantId),
        event.payload.subject,
        event.payload.version,
      );
    }),
    [TENANCY_EVENTS.memberRemoved]: eventHandler(
      memberRemovedPayload,
      async (event, { client }) => {
        await notifications.memberRemoved(
          inboxFor(client, event.tenantId),
          event.payload.subject,
          event.payload.version,
        );
      },
    ),
  };
}
