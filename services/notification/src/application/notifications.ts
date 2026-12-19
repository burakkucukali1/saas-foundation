// Application layer: use cases. They depend on the domain and on ports (interfaces) that the
// infrastructure implements; never on Express, pg, nodemailer or other adapters (docs/adr/0021).
import { z } from 'zod';
import {
  afterFailure,
  PAGE_SIZE,
  type DeliveryOutcome,
  type EmailSubscription,
  type Locale,
  type Notification,
} from '../domain/notification.ts';
import { renderEmail, type EmailContent } from '../domain/templates.ts';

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
 * Port for the emails waiting to be sent, across tenants. `attempt` locks the delivery for the time
 * of `work` and stores its outcome; it skips one that another dispatcher holds or that is no longer
 * due (sent meanwhile, or unsubscribed).
 */
export interface DeliveryQueue {
  due(limit: number, now: Date): Promise<DeliveryRef[]>;
  attempt(
    ref: DeliveryRef,
    now: Date,
    work: (delivery: DueDelivery) => Promise<DeliveryOutcome>,
  ): Promise<DeliveryOutcome | 'skipped'>;
}

/** Port for an email channel. Two implementations: SMTP (nodemailer) and in memory (tests). */
export interface EmailSender {
  /** Resolves once the mail server accepted the message; throws otherwise. */
  send(message: EmailContent & { readonly to: string }): Promise<void>;
}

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

/** How many due emails one round of the dispatcher takes at most. */
export const DISPATCH_BATCH = 20;

export interface DispatchDependencies {
  readonly queue: DeliveryQueue;
  readonly sender: EmailSender;
  readonly clock: () => Date;
}

export interface DispatchReport {
  readonly sent: number;
  readonly retrying: number;
  readonly failed: number;
  /** Deliveries whose attempt could not be made or stored (the database); tried in a later round. */
  readonly errors: number;
}

/** Why a send failed, short and without the message: an error text is stored with the delivery. */
const errorText = z
  .object({ code: z.string().max(40).optional(), name: z.string().max(60) })
  .transform(({ code, name }) => (code === undefined ? name : `${name} (${code})`));

function describe(error: unknown): string {
  const parsed = errorText.safeParse(error);
  return parsed.success ? parsed.data : 'send failed';
}

/** The error text of an email that could not be written (a bug): it is not tried again. */
export const RENDER_FAILED = 'render failed';

/**
 * One round of the dispatcher: sends the emails that are due, each once at most, and stores what
 * became of each. An email the mail server accepted but whose outcome could not be stored is sent
 * again in a later round: delivery is at least once (docs/adr/0021). One delivery that cannot be
 * attempted never holds up the others of the round.
 */
export async function dispatchDue({
  queue,
  sender,
  clock,
}: DispatchDependencies): Promise<DispatchReport> {
  const counts = { sent: 0, retrying: 0, failed: 0, errors: 0 };
  for (const ref of await queue.due(DISPATCH_BATCH, clock())) {
    let outcome: DeliveryOutcome | 'skipped';
    try {
      outcome = await queue.attempt(ref, clock(), async (delivery) => {
        let content: EmailContent;
        try {
          content = renderEmail(delivery.notification, delivery.locale, delivery.tenantName);
        } catch {
          return { status: 'failed', attempts: delivery.attempts, error: RENDER_FAILED };
        }
        try {
          await sender.send({ to: delivery.address, ...content });
          return { status: 'sent', attempts: delivery.attempts + 1, at: clock() };
        } catch (error) {
          return afterFailure(delivery.attempts, describe(error), clock());
        }
      });
    } catch {
      counts.errors += 1;
      continue;
    }
    if (outcome === 'skipped') continue;
    if (outcome.status === 'sent') counts.sent += 1;
    else if (outcome.status === 'pending') counts.retrying += 1;
    else counts.failed += 1;
  }
  return counts;
}
