// Presentation layer: translates HTTP to use cases and back. registerOperations has already parsed
// params, query and body with the schemas in operations.ts, the same ones openapi.json publishes.
// The caller is the subject of the verified access token, and the address is the token's verified
// one: never a value of the body (docs/adr/0021).
import { principalOf } from '@workspace/auth';
import { HttpProblem, type OperationHandlers } from '@workspace/http';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  NotAMemberError,
  NoVerifiedEmailError,
  PageSizeError,
  type Caller,
  type NotificationUseCases,
  type StoredSubscription,
} from '../../application/notifications.ts';
import type { Notification } from '../../domain/notification.ts';
import type {
  emailSubscriptionSchema,
  notificationOperations,
  notificationSchema,
} from './operations.ts';

function toJson(notification: Notification): z.input<typeof notificationSchema> {
  return { ...notification, occurredAt: notification.occurredAt.toISOString() };
}

function subscriptionJson(
  subscription: StoredSubscription | undefined,
): z.input<typeof emailSubscriptionSchema> {
  return subscription === undefined
    ? { subscribed: false }
    : { subscribed: true, address: subscription.address, locale: subscription.locale };
}

function callerOf(response: Response): Caller {
  const { subject, email } = principalOf(response);
  return email === undefined ? { subject } : { subject, email };
}

export function notificationHandlers(
  notifications: NotificationUseCases,
): OperationHandlers<typeof notificationOperations> {
  return {
    listNotifications: async ({ params, query }, _request, response) => {
      const items = await notifications
        .recent(params.tenantId, query.limit)
        .catch((error: unknown) => {
          // The query schema keeps the page size in range; this is the use case's own guard.
          if (error instanceof PageSizeError) throw new HttpProblem(400, { detail: error.message });
          throw error;
        });
      response.json({ items: items.map(toJson) });
    },
    getEmailSubscription: async ({ params }, _request, response) => {
      response.json(
        subscriptionJson(await notifications.subscription(params.tenantId, callerOf(response))),
      );
    },
    subscribeByEmail: async ({ params, body }, _request, response) => {
      const subscription = await notifications
        .subscribe(params.tenantId, callerOf(response), body)
        .catch((error: unknown) => {
          if (error instanceof NoVerifiedEmailError) {
            throw new HttpProblem(422, { detail: error.message });
          }
          // The access service follows the same member.removed later; until then this says no.
          if (error instanceof NotAMemberError)
            throw new HttpProblem(403, { detail: error.message });
          throw error;
        });
      response.json(subscriptionJson(subscription));
    },
    unsubscribeByEmail: async ({ params }, _request, response) => {
      await notifications.unsubscribe(params.tenantId, callerOf(response));
      response.status(204).end();
    },
  };
}
