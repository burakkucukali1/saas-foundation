import type {
  DeliveryQueue,
  DeliveryRef,
  NotificationInbox,
  NotificationStore,
  StoredSubscription,
} from '../../src/application/notifications.ts';
import type { DeliveryOutcome, Locale, Notification } from '../../src/domain/notification.ts';
import type { EmailSender } from '../../src/application/email-sender.ts';
import { textOf } from './rendered.ts';

/** An email delivery as the in-memory state keeps it. */
export interface MemoryDelivery {
  readonly tenantId: string;
  readonly notificationId: string;
  readonly subject: string;
  readonly address: string;
  readonly locale: Locale;
  readonly tenantName: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | undefined;
  sentAt: Date | undefined;
}

/**
 * The notification ports in memory, one state shared by all of them, with the PostgreSQL adapters'
 * behaviour (test-integration checks those): tenants apart, one notification per event, newest
 * first, one delivery per notification and subscriber.
 */
export function inMemoryNotifications(): {
  readonly inboxFor: (client: unknown, tenantId: string) => NotificationInbox;
  readonly store: NotificationStore;
  readonly queue: DeliveryQueue;
  readonly notifications: Map<string, Notification[]>;
  readonly subscriptions: Map<string, Map<string, StoredSubscription>>;
  readonly deliveries: MemoryDelivery[];
  /** tenant → subject → the latest membership change recorded. */
  readonly memberships: Map<string, Map<string, { version: number; present: boolean }>>;
} {
  const notifications = new Map<string, Notification[]>();
  const subscriptions = new Map<string, Map<string, StoredSubscription>>();
  const deliveries: MemoryDelivery[] = [];
  const memberships = new Map<string, Map<string, { version: number; present: boolean }>>();
  /** tenant → subject → the membership version a subscription was made under. */
  const subscriptionVersions = new Map<string, Map<string, number>>();
  const inner = <T>(outer: Map<string, Map<string, T>>, tenantId: string): Map<string, T> => {
    let map = outer.get(tenantId);
    if (map === undefined) {
      map = new Map();
      outer.set(tenantId, map);
    }
    return map;
  };

  const subscriptionsOf = (tenantId: string): Map<string, StoredSubscription> => {
    let map = subscriptions.get(tenantId);
    if (map === undefined) {
      map = new Map();
      subscriptions.set(tenantId, map);
    }
    return map;
  };
  const dropPending = (tenantId: string, subject: string): void => {
    for (let index = deliveries.length - 1; index >= 0; index -= 1) {
      const delivery = deliveries[index];
      if (
        delivery?.tenantId === tenantId &&
        delivery.subject === subject &&
        delivery.status === 'pending'
      ) {
        deliveries.splice(index, 1);
      }
    }
  };
  const endSubscription = (tenantId: string, subject: string): boolean => {
    const removed = subscriptionsOf(tenantId).delete(subject);
    inner(subscriptionVersions, tenantId).delete(subject);
    dropPending(tenantId, subject);
    return removed;
  };
  const find = (ref: DeliveryRef): MemoryDelivery | undefined =>
    deliveries.find(
      (d) =>
        d.tenantId === ref.tenantId &&
        d.notificationId === ref.notificationId &&
        d.subject === ref.subject,
    );

  const inboxFor = (_client: unknown, tenantId: string): NotificationInbox => ({
    add(notification) {
      const list = notifications.get(tenantId) ?? [];
      if (list.some((existing) => existing.id === notification.id)) return Promise.resolve(false);
      notifications.set(tenantId, [...list, notification]);
      return Promise.resolve(true);
    },
    subscriptions() {
      return Promise.resolve(
        [...subscriptionsOf(tenantId).values()].sort((a, b) => a.subject.localeCompare(b.subject)),
      );
    },
    queueEmails(notificationId, subscribers, at) {
      for (const subscriber of subscribers) {
        const ref = { tenantId, notificationId, subject: subscriber.subject };
        if (find(ref) !== undefined) continue;
        deliveries.push({
          ...ref,
          address: subscriber.address,
          locale: subscriber.locale,
          tenantName: subscriber.tenantName,
          status: 'pending',
          attempts: 0,
          nextAttemptAt: at,
          lastError: undefined,
          sentAt: undefined,
        });
      }
      return Promise.resolve();
    },
    recordMembership(subject, version, present) {
      const map = inner(memberships, tenantId);
      const existing = map.get(subject);
      if (existing !== undefined && existing.version >= version) return Promise.resolve(false);
      map.set(subject, { version, present });
      return Promise.resolve(true);
    },
    removeSubscriptionsBefore(subject, version) {
      const map = subscriptionsOf(tenantId);
      const madeUnder = inner(subscriptionVersions, tenantId).get(subject);
      if (madeUnder === undefined || madeUnder >= version) return Promise.resolve(false);
      map.delete(subject);
      inner(subscriptionVersions, tenantId).delete(subject);
      dropPending(tenantId, subject);
      return Promise.resolve(true);
    },
    subscribers(subject) {
      const all = [...subscriptionsOf(tenantId).values()]
        .map((each) => ({ subject: each.subject, subscribedAt: each.subscribedAt }))
        .sort((a, b) => a.subject.localeCompare(b.subject));
      return Promise.resolve(
        subject === undefined ? all : all.filter((each) => each.subject === subject),
      );
    },
    removeSubscription({ subject, subscribedAt }) {
      const current = subscriptionsOf(tenantId).get(subject)?.subscribedAt;
      if (current?.getTime() === subscribedAt.getTime()) endSubscription(tenantId, subject);
      return Promise.resolve();
    },
  });

  const store: NotificationStore = {
    recent(tenantId, limit) {
      const list = [...(notifications.get(tenantId) ?? [])].sort(
        (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || b.id.localeCompare(a.id),
      );
      return Promise.resolve(list.slice(0, limit));
    },
    subscription(tenantId, subject) {
      return Promise.resolve(subscriptionsOf(tenantId).get(subject));
    },
    subscribe(tenantId, subscription) {
      const membership = inner(memberships, tenantId).get(subscription.subject) ?? {
        version: 0,
        present: true,
      };
      if (!membership.present) return Promise.resolve('removed');
      subscriptionsOf(tenantId).set(subscription.subject, subscription);
      inner(subscriptionVersions, tenantId).set(subscription.subject, membership.version);
      return Promise.resolve('subscribed');
    },
    unsubscribe(tenantId, subject) {
      return Promise.resolve(endSubscription(tenantId, subject));
    },
  };

  const queue: DeliveryQueue = {
    due(limit, now) {
      return Promise.resolve(
        deliveries
          .filter((d) => d.status === 'pending' && d.nextAttemptAt <= now)
          .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())
          .slice(0, limit)
          .map(({ tenantId, notificationId, subject }) => ({ tenantId, notificationId, subject })),
      );
    },
    async attempt(ref, now, work) {
      const delivery = find(ref);
      if (delivery?.status !== 'pending' || delivery.nextAttemptAt > now) return 'skipped';
      // As PostgreSQL: an email due again after its subscription ended is dropped.
      if (!subscriptionsOf(ref.tenantId).has(ref.subject)) {
        deliveries.splice(deliveries.indexOf(delivery), 1);
        return 'skipped';
      }
      const notification = notifications
        .get(ref.tenantId)
        ?.find((candidate) => candidate.id === ref.notificationId);
      if (notification === undefined) throw new Error('a delivery without its notification');
      const outcome: DeliveryOutcome = await work({
        ...ref,
        notification,
        address: delivery.address,
        locale: delivery.locale,
        tenantName: delivery.tenantName,
        attempts: delivery.attempts,
      });
      delivery.status = outcome.status;
      delivery.attempts = outcome.attempts;
      if (outcome.status === 'sent') {
        delivery.sentAt = outcome.at;
        delivery.lastError = undefined;
      } else {
        delivery.lastError = outcome.error;
        if (outcome.status === 'pending') delivery.nextAttemptAt = outcome.nextAttemptAt;
      }
      return outcome;
    },
  };

  return { inboxFor, store, queue, notifications, subscriptions, deliveries, memberships };
}

/** An email as a reader gets it. */
export interface RecordedEmail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly idempotencyKey: string;
  readonly unsubscribeUrl: string | undefined;
  readonly repeatable: boolean | undefined;
}

/** An email channel that keeps what it was given; `fail` makes the next sends throw. */
export function recordingSender(): EmailSender & {
  readonly sent: RecordedEmail[];
  /** The idempotency key of every attempt, the failed ones too. */
  readonly keys: string[];
  fail: Error | undefined;
} {
  const sender: ReturnType<typeof recordingSender> = {
    sent: [],
    keys: [],
    fail: undefined,
    send({ to, content, idempotencyKey, unsubscribeUrl, repeatable }) {
      sender.keys.push(idempotencyKey);
      if (sender.fail !== undefined) return Promise.reject(sender.fail);
      sender.sent.push({
        to,
        subject: content.subject,
        text: textOf(content),
        idempotencyKey,
        unsubscribeUrl,
        repeatable,
      });
      return Promise.resolve();
    },
  };
  return sender;
}
