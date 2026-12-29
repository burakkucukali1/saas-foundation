// Application layer: use cases. They depend on the domain and on ports (interfaces) that the
// infrastructure implements; never on Express, pg, nodemailer or other adapters (docs/adr/0021).
import {
  PAGE_SIZE,
  type EmailSubscription,
  type Locale,
  type Notification,
} from '../domain/notification.ts';
import { renderEmail } from '../domain/templates.ts';
import {
  dispatchQueue,
  type DispatchReport,
  type EmailQueue,
  type EmailSender,
} from './email-sender.ts';

/** A subscription as the inbox keeps it: with the name its emails give the tenant. */
export interface StoredSubscription extends EmailSubscription {
  readonly tenantName: string;
}

/**
 * Port for what one event changes, inside the event's tenant transaction (the consumer's inbox
 * transaction, docs/adr/0012): everything or nothing. Two implementations: PostgreSQL and in memory.
 */
export interface NotificationInbox {
  /** Stores the notification; false when it is stored already (the same event again). */
  add(notification: Notification): Promise<boolean>;
  /**
   * The tenant's current email subscriptions, held until the transaction ends: an unsubscribe or a
   * member's removal waits, so it also removes the emails this event queues for them.
   */
  subscriptions(): Promise<StoredSubscription[]>;
  /** Queues one email of the notification for each subscription, due at `at`. */
  queueEmails(
    notificationId: string,
    subscriptions: readonly StoredSubscription[],
    at: Date,
  ): Promise<void>;
  /**
   * Records a membership change of the tenancy service (docs/adr/0015): the subject is a member
   * (`present`) or not, as of `version`. False when a change of the same or a later version is
   * recorded already: this one is late and changes nothing.
   */
  recordMembership(subject: string, version: number, present: boolean): Promise<boolean>;
  /**
   * Removes the subject's subscription if it was made while their membership was older than
   * `version`, with the emails still waiting for it; true when there was one.
   */
  removeSubscriptionsBefore(subject: string, version: number): Promise<boolean>;
}

/** Port for what users read and change over HTTP; every method is scoped to one tenant. */
export interface NotificationStore {
  /** Newest first. */
  recent(tenantId: string, limit: number): Promise<Notification[]>;
  subscription(tenantId: string, subject: string): Promise<StoredSubscription | undefined>;
  /**
   * Creates or replaces the subject's subscription, tied to their membership's version, in one
   * transaction with the check. 'removed' (and nothing stored) when the tenancy service's last
   * recorded change says the subject is no longer a member.
   */
  subscribe(tenantId: string, subscription: StoredSubscription): Promise<'subscribed' | 'removed'>;
  /** Removes it, with the emails still waiting for it; false when there was none. */
  unsubscribe(tenantId: string, subject: string): Promise<boolean>;
}

/** One email waiting to be sent: where it is (its tenant and keys). */
export interface DeliveryRef {
  readonly tenantId: string;
  readonly notificationId: string;
  readonly subject: string;
}

/** What the dispatcher needs of a due email to send it. */
export interface DueDelivery extends DeliveryRef {
  readonly notification: Notification;
  readonly address: string;
  readonly locale: Locale;
  readonly tenantName: string;
  /** Attempts so far. */
  readonly attempts: number;
}

/**
 * Port for the notifications' emails waiting to be sent, across tenants. An email whose subscriber
 * unsubscribed meanwhile is no longer due. Two implementations: PostgreSQL and in memory.
 */
export type DeliveryQueue = EmailQueue<DeliveryRef, DueDelivery>;

/** The caller has no verified email address in their token (Keycloak's `email_verified`). */
export class NoVerifiedEmailError extends Error {
  constructor() {
    super('Your account has no verified email address.');
    this.name = 'NoVerifiedEmailError';
  }
}

/**
 * The caller is no longer a member of the tenant (the tenancy service's member.removed is recorded),
 * though the access service let the request through: its decisions follow the same event later.
 */
export class NotAMemberError extends Error {
  constructor() {
    super('You are no longer a member of this tenant.');
    this.name = 'NotAMemberError';
  }
}

export class PageSizeError extends Error {
  constructor(limit: number) {
    super(`A page has 1 to ${String(PAGE_SIZE.max)} notifications, not ${String(limit)}.`);
    this.name = 'PageSizeError';
  }
}

/** The authenticated caller: their subject, and their address when Keycloak verified it. */
export interface Caller {
  readonly subject: string;
  readonly email?: string;
}

export interface NotificationDependencies {
  readonly store: NotificationStore;
  readonly clock: () => Date;
}

/**
 * The declared return type of notificationUseCases (exported functions declare theirs), not a port.
 * `tenantId` is the tenant of the path, which the access service checked for the caller.
 */
export interface NotificationUseCases {
  /** Stores a notification from an event and queues its emails; 'duplicate' for the same event. */
  notify(inbox: NotificationInbox, notification: Notification): Promise<'notified' | 'duplicate'>;
  /** A subject became a member of the tenant (tenancy's member.added, with its version). */
  memberAdded(inbox: NotificationInbox, subject: string, version: number): Promise<void>;
  /**
   * A member left the tenant: their subscription goes too, unless it was made after a later
   * membership change (the member came back). A late event changes nothing.
   */
  memberRemoved(inbox: NotificationInbox, subject: string, version: number): Promise<void>;
  recent(tenantId: string, limit: number): Promise<Notification[]>;
  subscription(tenantId: string, caller: Caller): Promise<StoredSubscription | undefined>;
  /**
   * Subscribes the caller at their verified address; NoVerifiedEmailError without one,
   * NotAMemberError when they left the tenant.
   */
  subscribe(
    tenantId: string,
    caller: Caller,
    choice: { readonly locale: Locale; readonly tenantName: string },
  ): Promise<StoredSubscription>;
  unsubscribe(tenantId: string, caller: Caller): Promise<void>;
}

export function notificationUseCases({
  store,
  clock,
}: NotificationDependencies): NotificationUseCases {
  return {
    async notify(inbox, notification) {
      if (!(await inbox.add(notification))) return 'duplicate';
      const subscriptions = await inbox.subscriptions();
      if (subscriptions.length > 0) {
        await inbox.queueEmails(notification.id, subscriptions, clock());
      }
      return 'notified';
    },
    async memberAdded(inbox, subject, version) {
      await inbox.recordMembership(subject, version, true);
    },
    async memberRemoved(inbox, subject, version) {
      if (await inbox.recordMembership(subject, version, false)) {
        await inbox.removeSubscriptionsBefore(subject, version);
      }
    },
    recent(tenantId, limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_SIZE.max) {
        return Promise.reject(new PageSizeError(limit));
      }
      return store.recent(tenantId, limit);
    },
    subscription(tenantId, caller) {
      return store.subscription(tenantId, caller.subject);
    },
    async subscribe(tenantId, caller, choice) {
      if (caller.email === undefined) throw new NoVerifiedEmailError();
      const subscription: StoredSubscription = {
        subject: caller.subject,
        address: caller.email,
        locale: choice.locale,
        tenantName: choice.tenantName,
        subscribedAt: clock(),
      };
      if ((await store.subscribe(tenantId, subscription)) === 'removed')
        throw new NotAMemberError();
      return subscription;
    },
    async unsubscribe(tenantId, caller) {
      await store.unsubscribe(tenantId, caller.subject);
    },
  };
}

/** One round of the dispatcher over the notifications' emails. */
export function dispatchDue(dependencies: {
  readonly queue: DeliveryQueue;
  readonly sender: EmailSender;
  readonly clock: () => Date;
}): Promise<DispatchReport> {
  return dispatchQueue({
    ...dependencies,
    message: (delivery) => ({
      to: delivery.address,
      content: renderEmail(delivery.notification, delivery.locale, delivery.tenantName),
      idempotencyKey: `notification/${delivery.tenantId}/${delivery.notificationId}/${delivery.subject}`,
    }),
  });
}
