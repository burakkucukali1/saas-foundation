// Infrastructure: the notification ports on PostgreSQL. Every query of tenant data runs in the
// tenant's transaction, so row-level security keeps tenants apart (docs/adr/0010); SQL uses
// parameters only.
import { withSettingsTransaction, withTenantTransaction } from '@workspace/db';
import type pg from 'pg';
import { z } from 'zod';
import type {
  DeliveryQueue,
  DeliveryRef,
  NotificationInbox,
  NotificationStore,
  StoredSubscription,
  Subscriber,
} from '../application/notifications.ts';
import { LOCALES, type DeliveryOutcome, type Notification } from '../domain/notification.ts';

/** The setting the dispatcher's cross-tenant read needs (migrations, email_deliveries policy). */
export const DISPATCHER_SETTING = 'app.email_dispatcher';

/** The error text of a delivery whose stored notification cannot be read (a bug): given up. */
export const UNREADABLE = 'unreadable';

/**
 * How long an unsubscribe or a member's removal waits for an event's transaction that holds the
 * subscription, before it fails and is tried again (the HTTP caller, or the consumer's retry). It
 * never waits for the dispatcher: see DROP_PENDING.
 */
const LOCK_TIMEOUT = "SET LOCAL lock_timeout = '5s'";

/**
 * Drops the subject's emails not sent yet, except one the dispatcher is sending now (locked): that
 * send finishes, and the dispatcher drops the email if it is due again without a subscription.
 */
const DROP_PENDING = `DELETE FROM email_deliveries
  WHERE (tenant_id, notification_id, subject) IN (
    SELECT tenant_id, notification_id, subject FROM email_deliveries
     WHERE subject = $1 AND status = 'pending'
       FOR UPDATE SKIP LOCKED)`;

const key = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const count = z.number().int().nonnegative();

/** A stored notification, parsed: a row of another kind or shape is a bug, not a user's error. */
const notificationRow = z
  .object({ id: z.string(), kind: z.string(), params: z.unknown(), occurred_at: z.date() })
  .transform((row, context): Notification => {
    const base = { id: row.id, occurredAt: row.occurred_at };
    if (row.kind === 'plan-changed') {
      const params = z.strictObject({ plan: key, previousPlan: key }).safeParse(row.params);
      if (params.success) return { ...base, kind: 'plan-changed', params: params.data };
    } else if (row.kind === 'limit-reached') {
      const params = z.strictObject({ meter: key, limit: count }).safeParse(row.params);
      if (params.success) return { ...base, kind: 'limit-reached', params: params.data };
    }
    context.addIssue({ code: 'custom', message: `notification ${row.id} cannot be read` });
    return z.NEVER;
  });

const subscriptionRow = z
  .object({
    subject: z.string(),
    address: z.string(),
    locale: z.enum(LOCALES),
    tenant_name: z.string(),
    subscribed_at: z.date(),
  })
  .transform((row): StoredSubscription => ({
    subject: row.subject,
    address: row.address,
    locale: row.locale,
    tenantName: row.tenant_name,
    subscribedAt: row.subscribed_at,
  }));

const SUBSCRIPTION_COLUMNS = 'subject, address, locale, tenant_name, subscribed_at';

const subscriberRow = z
  .object({ subject: z.string(), subscribed_at: z.date() })
  .transform((row): Subscriber => ({ subject: row.subject, subscribedAt: row.subscribed_at }));

const membershipRow = z.object({
  version: z.coerce.number().int().nonnegative(),
  present: z.boolean(),
});

/** The inbox of one event's tenant transaction (the consumer's client). */
export function postgresNotificationInbox(
  client: Pick<pg.PoolClient, 'query'>,
  tenantId: string,
): NotificationInbox {
  return {
    async add(notification) {
      const result = await client.query(
        `INSERT INTO notifications (tenant_id, id, kind, params, occurred_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, id) DO NOTHING`,
        [
          tenantId,
          notification.id,
          notification.kind,
          JSON.stringify(notification.params),
          notification.occurredAt,
        ],
      );
      return result.rowCount === 1;
    },
    async subscriptions() {
      // FOR KEY SHARE: a delete of a subscription waits for this transaction, then also deletes the
      // emails it queued (unsubscribe, removeSubscriptionsBefore).
      const result = await client.query(
        `SELECT ${SUBSCRIPTION_COLUMNS} FROM email_subscriptions ORDER BY subject FOR KEY SHARE`,
      );
      return result.rows.map((row) => subscriptionRow.parse(row));
    },
    async queueEmails(notificationId, subscriptions, at) {
      // One statement for all of them: unnest pairs the arrays element by element.
      await client.query(
        `INSERT INTO email_deliveries
           (tenant_id, notification_id, subject, address, locale, tenant_name, next_attempt_at)
         SELECT $1, $2, s.subject, s.address, s.locale, s.tenant_name, $7
           FROM unnest($3::text[], $4::text[], $5::text[], $6::text[])
                AS s (subject, address, locale, tenant_name)
         ON CONFLICT (tenant_id, notification_id, subject) DO NOTHING`,
        [
          tenantId,
          notificationId,
          subscriptions.map((s) => s.subject),
          subscriptions.map((s) => s.address),
          subscriptions.map((s) => s.locale),
          subscriptions.map((s) => s.tenantName),
          at,
        ],
      );
    },
    async recordMembership(subject, version, present) {
      // The row lock serializes the events of one subject and a subscribe (which locks it too);
      // the WHERE keeps the highest version.
      const result = await client.query(
        `INSERT INTO memberships (tenant_id, subject, version, present) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, subject) DO UPDATE
           SET version = EXCLUDED.version, present = EXCLUDED.present
         WHERE memberships.version < EXCLUDED.version`,
        [tenantId, subject, version, present],
      );
      return result.rowCount === 1;
    },
    async removeSubscriptionsBefore(subject, version) {
      await client.query(LOCK_TIMEOUT);
      const removed = await client.query(
        'DELETE FROM email_subscriptions WHERE subject = $1 AND member_version < $2',
        [subject, version],
      );
      if (removed.rowCount === 0) return false;
      await client.query(DROP_PENDING, [subject]);
      return true;
    },
    async subscribers(subject) {
      // No lock: two events of the tenant that both delete what they read must not hold it first.
      const result = await client.query(
        `SELECT subject, subscribed_at FROM email_subscriptions
          WHERE $1::text IS NULL OR subject = $1 ORDER BY subject`,
        [subject ?? null],
      );
      return result.rows.map((row) => subscriberRow.parse(row));
    },
    async removeSubscription({ subject, subscribedAt }) {
      await client.query(LOCK_TIMEOUT);
      const removed = await client.query(
        'DELETE FROM email_subscriptions WHERE subject = $1 AND subscribed_at = $2',
        [subject, subscribedAt],
      );
      if (removed.rowCount === 1) await client.query(DROP_PENDING, [subject]);
    },
  };
}

/** Ends the subject's subscription and drops its emails not sent yet; false when there was none. */
async function endSubscription(
  client: Pick<pg.PoolClient, 'query'>,
  subject: string,
): Promise<boolean> {
  await client.query(LOCK_TIMEOUT);
  const removed = await client.query('DELETE FROM email_subscriptions WHERE subject = $1', [
    subject,
  ]);
  // Emails already queued for the subscriber are not sent any more.
  await client.query(DROP_PENDING, [subject]);
  return removed.rowCount === 1;
}

export function postgresNotificationStore(pool: pg.Pool): NotificationStore {
  return {
    recent(tenantId, limit) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const result = await client.query(
          `SELECT id, kind, params, occurred_at FROM notifications
            ORDER BY occurred_at DESC, id DESC LIMIT $1`,
          [limit],
        );
        return result.rows.map((row) => notificationRow.parse(row));
      });
    },
    subscription(tenantId, subject) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        const result = await client.query(
          `SELECT ${SUBSCRIPTION_COLUMNS} FROM email_subscriptions WHERE subject = $1`,
          [subject],
        );
        const row: unknown = result.rows[0];
        return row === undefined ? undefined : subscriptionRow.parse(row);
      });
    },
    subscribe(tenantId, subscription) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        // The membership row, created at version 0 when no event of the subject arrived yet, and
        // locked: a member.removed of the subject waits, then removes this subscription too.
        await client.query(
          `INSERT INTO memberships (tenant_id, subject, version, present) VALUES ($1, $2, 0, true)
           ON CONFLICT (tenant_id, subject) DO NOTHING`,
          [tenantId, subscription.subject],
        );
        const membership = membershipRow.parse(
          (
            await client.query(
              'SELECT version, present FROM memberships WHERE subject = $1 FOR SHARE',
              [subscription.subject],
            )
          ).rows[0],
        );
        if (!membership.present) return 'removed' as const;
        await client.query(
          `INSERT INTO email_subscriptions (tenant_id, ${SUBSCRIPTION_COLUMNS}, member_version)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (tenant_id, subject) DO UPDATE
             SET address = EXCLUDED.address, locale = EXCLUDED.locale,
                 tenant_name = EXCLUDED.tenant_name, subscribed_at = EXCLUDED.subscribed_at,
                 member_version = EXCLUDED.member_version`,
          [
            tenantId,
            subscription.subject,
            subscription.address,
            subscription.locale,
            subscription.tenantName,
            subscription.subscribedAt,
            membership.version,
          ],
        );
        return 'subscribed' as const;
      });
    },
    unsubscribe(tenantId, subject) {
      return withTenantTransaction(pool, tenantId, (client) => endSubscription(client, subject));
    },
  };
}

const refRow = z
  .object({ tenant_id: z.string(), notification_id: z.string(), subject: z.string() })
  .transform((row): DeliveryRef => ({
    tenantId: row.tenant_id,
    notificationId: row.notification_id,
    subject: row.subject,
  }));

const subscribedRow = z.object({ subscribed: z.boolean() });

const dueRow = z.object({
  address: z.string(),
  locale: z.enum(LOCALES),
  tenant_name: z.string(),
  attempts: count,
  id: z.string(),
  kind: z.string(),
  params: z.unknown(),
  occurred_at: z.date(),
});

export function postgresDeliveryQueue(pool: pg.Pool): DeliveryQueue {
  return {
    due(limit, now) {
      return withSettingsTransaction(pool, { [DISPATCHER_SETTING]: 'on' }, async (client) => {
        const result = await client.query(
          `SELECT tenant_id, notification_id, subject FROM email_deliveries
            WHERE status = 'pending' AND next_attempt_at <= $1
            ORDER BY next_attempt_at, tenant_id, notification_id, subject
            LIMIT $2`,
          [now, limit],
        );
        return result.rows.map((row) => refRow.parse(row));
      });
    },
    attempt(ref, now, work) {
      return withTenantTransaction(pool, ref.tenantId, async (client) => {
        // Locked for the time of the send: another dispatcher skips it rather than sending it too.
        const result = await client.query(
          // `failure` is read so that a database without the column fails here, before the send:
          // failing after it would send the same email again every round.
          `SELECT d.address, d.locale, d.tenant_name, d.attempts, d.failure,
                  n.id, n.kind, n.params, n.occurred_at,
                  EXISTS (SELECT 1 FROM email_subscriptions s
                           WHERE s.tenant_id = d.tenant_id AND s.subject = d.subject) AS subscribed
             FROM email_deliveries d
             JOIN notifications n ON n.tenant_id = d.tenant_id AND n.id = d.notification_id
            WHERE d.tenant_id = $1 AND d.notification_id = $2 AND d.subject = $3
              AND d.status = 'pending' AND d.next_attempt_at <= $4
              FOR UPDATE OF d SKIP LOCKED`,
          [ref.tenantId, ref.notificationId, ref.subject, now],
        );
        const row: unknown = result.rows[0];
        if (row === undefined) return 'skipped' as const;
        // The subscription ended while this email was being sent (DROP_PENDING skipped it).
        if (subscribedRow.safeParse(row).data?.subscribed === false) {
          await client.query(
            'DELETE FROM email_deliveries WHERE tenant_id = $1 AND notification_id = $2 AND subject = $3',
            [ref.tenantId, ref.notificationId, ref.subject],
          );
          return 'skipped' as const;
        }
        const parsed = dueRow.safeParse(row);
        const notification = parsed.success ? notificationRow.safeParse(parsed.data) : undefined;
        // A row this code cannot read is given up at once, so it never comes back every round.
        const outcome: DeliveryOutcome =
          parsed.success && notification?.success === true
            ? await work({
                ...ref,
                address: parsed.data.address,
                locale: parsed.data.locale,
                tenantName: parsed.data.tenant_name,
                attempts: parsed.data.attempts,
                notification: notification.data,
              })
            : {
                status: 'failed',
                attempts: parsed.success ? parsed.data.attempts : 0,
                error: UNREADABLE,
                failure: 'permanent',
              };
        await client.query(
          `UPDATE email_deliveries
              SET status = $4, attempts = $5, sent_at = $6, next_attempt_at = COALESCE($7, next_attempt_at),
                  last_error = $8, failure = $9
            WHERE tenant_id = $1 AND notification_id = $2 AND subject = $3`,
          [
            ref.tenantId,
            ref.notificationId,
            ref.subject,
            outcome.status,
            outcome.attempts,
            outcome.status === 'sent' ? outcome.at : null,
            outcome.status === 'pending' ? outcome.nextAttemptAt : null,
            outcome.status === 'sent' ? null : outcome.error,
            outcome.status === 'failed' ? outcome.failure : null,
          ],
        );
        return outcome;
      });
    },
  };
}
