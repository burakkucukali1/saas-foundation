// Presentation for events: maps the billing service's subscription event (contract v1 in
// @workspace/contracts) to the use case. The consumer (main.ts) runs each handler in the event's
// tenant transaction and checks that the billing broker user published it.
import { BILLING_EVENTS, subscriptionChangedPayload } from '@workspace/contracts';
import {
  eventHandler,
  PermanentEventError,
  type EventHandler,
  type HandlerContext,
} from '@workspace/messaging';
import { UnknownPlanError } from '../../application/entitlements.ts';
import type { SubscriptionUseCases, SubscriptionWriter } from '../../application/subscriptions.ts';

/** The consumer's name: queues `entitlement.billing-subscriptions…`. */
export const SUBSCRIPTION_CONSUMER = 'billing-subscriptions';

export function subscriptionHandlers(
  subscriptions: SubscriptionUseCases,
  writerFor: (client: HandlerContext['client'], tenantId: string) => SubscriptionWriter,
): Readonly<Record<string, EventHandler>> {
  return {
    [BILLING_EVENTS.subscriptionChanged]: eventHandler(
      subscriptionChangedPayload,
      async (event, { client }) => {
        const { plan, status, version, actor } = event.payload;
        try {
          await subscriptions.subscriptionChanged(
            writerFor(client, event.tenantId),
            { plan, status, version, actor },
            event.correlationId,
          );
        } catch (error) {
          // Billing sells a plan this catalog does not have: no retry can fix that.
          if (error instanceof UnknownPlanError) throw new PermanentEventError(error.message);
          throw error;
        }
      },
    ),
  };
}
