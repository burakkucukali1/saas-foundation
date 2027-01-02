import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dispatchDue,
  NotAMemberError,
  notificationUseCases,
  type DeliveryQueue,
  type DeliveryRef,
  type ReadersAmong,
} from '../src/application/notifications.ts';
import { SERVICE_NAME } from '../src/config.ts';
import {
  FIRST_RETRY_DELAY_MS,
  LOCALES,
  MAX_ATTEMPTS,
  type Notification,
} from '../src/domain/notification.ts';
import {
  DISPATCHER_SETTING,
  postgresDeliveryQueue,
  postgresNotificationInbox,
  postgresNotificationStore,
  UNREADABLE,
} from '../src/infrastructure/postgres-notifications.ts';
import { recordingSender } from '../test/support/in-memory-notifications.ts';
import { everyoneReads, links } from '../test/support/unsubscribe.ts';

// The PostgreSQL adapters against a real database, migrated by the service's own migrations and used
// through the app role, as in production. Each test uses tenants of its own (fictional, random ids),
// so the dispatcher's cross-tenant queries are checked by the tenants they return.

const logger = createLogger({ name: 'notification-it', level: 'silent' });
let postgres: TestPostgres | undefined;
let appPool: pg.Pool | undefined;

function app(): pg.Pool {
  if (appPool === undefined) throw new Error('no app pool');
  return appPool;
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME),
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  appPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'notification-it',
    logger,
  });
});

afterAll(async () => {
  await appPool?.end();
  await postgres?.stop();
});

const START = new Date('2026-12-19T10:00:00.000Z');

function useCases(
  now = START,
  readersAmong: ReadersAmong = everyoneReads,
): ReturnType<typeof notificationUseCases> {
  return notificationUseCases({
    store: postgresNotificationStore(app()),
    readersAmong,
    clock: () => now,
  });
}

function planChanged(occurredAt = START): Notification {
  return {
    id: randomUUID(),
    kind: 'plan-changed',
    params: { plan: 'standard', previousPlan: 'free' },
    occurredAt,
  };
}

/** As the consumer does: in the event's tenant transaction. */
function notify(tenantId: string, notification: Notification, now = START): Promise<string> {
  return withTenantTransaction(app(), tenantId, (client) =>
    useCases(now).notify(postgresNotificationInbox(client, tenantId), notification),
  );
}

const alice = { subject: 'user-alice', email: 'alice@example.test' };
const bob = { subject: 'user-bob', email: 'bob@example.test' };
const north = { locale: 'en', tenantName: 'North' } as const;

interface DeliveryRow {
  subject: string;
  status: string;
  attempts: number;
  last_error: string | null;
  failure: string | null;
  sent_at: Date | null;
  next_attempt_at: Date;
}

function deliveriesOf(tenantId: string): Promise<DeliveryRow[]> {
  return withTenantTransaction(app(), tenantId, async (client) => {
    const result = await client.query<DeliveryRow>(
      `SELECT subject, status, attempts, last_error, failure, sent_at, next_attempt_at
         FROM email_deliveries ORDER BY subject`,
    );
    return result.rows;
  });
}

/** The due emails of the given tenants only (other tests' tenants are in the same table). */
async function dueOf(tenants: readonly string[], now: Date): Promise<DeliveryRef[]> {
  const queue = postgresDeliveryQueue(app());
  return (await queue.due(1000, now)).filter((ref) => tenants.includes(ref.tenantId));
}

/** The PostgreSQL queue, seeing the given tenants only: tests do not depend on each other's rows. */
function queueOf(tenants: readonly string[]): DeliveryQueue {
  const queue = postgresDeliveryQueue(app());
  return {
    due: async (limit, now) => (await dueOf(tenants, now)).slice(0, limit),
    attempt: (ref, now, work) => queue.attempt(ref, now, work),
  };
}

/** As the consumer does with a tenancy event: in the event's tenant transaction. */
function membership(
  tenantId: string,
  subject: string,
  version: number,
  present: boolean,
): Promise<void> {
  return withTenantTransaction(app(), tenantId, (client) => {
    const inbox = postgresNotificationInbox(client, tenantId);
    return present
      ? useCases().memberAdded(inbox, subject, version)
      : useCases().memberRemoved(inbox, subject, version);
  });
}

/** A promise and the function that settles it. */
function signal(): { promise: Promise<void>; fire: () => void } {
  let fire = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { promise, fire };
}

/**
 * The app pool, but each of its clients waits on `pause` once a query matching `pattern` returned:
 * a transaction stopped at a chosen point, to run another one meanwhile.
 */
function pausingPool(pattern: RegExp, pause: () => Promise<void>): pg.Pool {
  const pool = app();
  return new Proxy(pool, {
    get(target, property) {
      if (property !== 'connect') {
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function'
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      }
      return async (): Promise<pg.PoolClient> => {
        const client = await target.connect();
        const query = async (text: string, values?: unknown[]): Promise<pg.QueryResult> => {
          const result = await client.query(text, values);
          if (pattern.test(text)) await pause();
          return result;
        };
        return new Proxy(client, {
          get(inner, name) {
            if (name === 'query') return query;
            const value: unknown = Reflect.get(inner, name);
            return typeof value === 'function'
              ? (...args: unknown[]): unknown => Reflect.apply(value, inner, args)
              : value;
          },
        });
      };
    },
  });
}

/** Whether the promise is still pending after a short wait (it waits on a lock). */
async function stillWaiting(promise: Promise<unknown>): Promise<boolean> {
  const timeout = new Promise<'waiting'>((resolve) =>
    setTimeout(() => {
      resolve('waiting');
    }, 300),
  );
  return (await Promise.race([promise.then(() => 'done'), timeout])) === 'waiting';
}

describe('row-level security', () => {
  it('holds for the app role on every table', async () => {
    expect(await rowSecurityProblems(app())).toEqual([]);
  });

  it("keeps a tenant's notifications and subscriptions from every other tenant", async () => {
    const [tenant, other] = [randomUUID(), randomUUID()];
    await useCases().subscribe(tenant, alice, north);
    await notify(tenant, planChanged());
    expect(await useCases().recent(other, 10)).toEqual([]);
    expect(await useCases().subscription(other, alice)).toBeUndefined();
    expect(await deliveriesOf(other)).toEqual([]);
    // Outside a tenant transaction the app role sees nothing at all.
    for (const table of [
      'notifications',
      'email_subscriptions',
      'email_deliveries',
      'memberships',
    ]) {
      const { rows } = await app().query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows, table).toEqual([{ n: 0 }]);
    }
  });

  it("refuses to write into another tenant's rows", async () => {
    const [tenant, other] = [randomUUID(), randomUUID()];
    await expect(
      withTenantTransaction(app(), tenant, (client) =>
        postgresNotificationInbox(client, other).add(planChanged()),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('lets the dispatcher setting read due emails of all tenants, and change nothing', async () => {
    const [tenant, other] = [randomUUID(), randomUUID()];
    for (const id of [tenant, other]) {
      await useCases().subscribe(id, alice, north);
      await notify(id, planChanged());
    }
    expect((await dueOf([tenant, other], START)).map((ref) => ref.tenantId).sort()).toEqual(
      [tenant, other].sort(),
    );
    const changed = await withSettingsTransaction(
      app(),
      { [DISPATCHER_SETTING]: 'on' },
      async (client) => {
        const update = await client.query(`UPDATE email_deliveries SET attempts = 99`);
        const remove = await client.query('DELETE FROM email_deliveries');
        const notifications = await client.query('SELECT 1 FROM notifications');
        return [update.rowCount, remove.rowCount, notifications.rowCount];
      },
    );
    expect(changed).toEqual([0, 0, 0]);
  });

  it('gives the dispatcher setting no subscriptions or memberships, and no writes', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    const seen = await withSettingsTransaction(
      app(),
      { [DISPATCHER_SETTING]: 'on' },
      async (client) => {
        const subscriptions = await client.query('SELECT 1 FROM email_subscriptions');
        const memberships = await client.query('SELECT 1 FROM memberships');
        return [subscriptions.rowCount, memberships.rowCount];
      },
    );
    expect(seen).toEqual([0, 0]);
    await expect(
      withSettingsTransaction(app(), { [DISPATCHER_SETTING]: 'on' }, (client) =>
        client.query(
          `INSERT INTO email_deliveries
             (tenant_id, notification_id, subject, address, locale, tenant_name, next_attempt_at)
           VALUES ($1, $2, 'user-x', 'x@example.test', 'en', 'North', now())`,
          [tenant, randomUUID()],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('ignores the dispatcher setting inside a tenant transaction', async () => {
    const [tenant, other] = [randomUUID(), randomUUID()];
    await useCases().subscribe(other, alice, north);
    await notify(other, planChanged());
    const count = await withTenantTransaction(app(), tenant, async (client) => {
      await client.query(`SELECT set_config($1, 'on', true)`, [DISPATCHER_SETTING]);
      const result = await client.query('SELECT 1 FROM email_deliveries');
      return result.rowCount;
    });
    expect(count).toBe(0);
  });

  it("refuses to write subscriptions or memberships into another tenant's rows", async () => {
    const [tenant, other] = [randomUUID(), randomUUID()];
    await expect(
      withTenantTransaction(app(), tenant, (client) =>
        postgresNotificationInbox(client, other).recordMembership('user-x', 1, true),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      withTenantTransaction(app(), tenant, (client) =>
        client.query(
          `INSERT INTO email_subscriptions (tenant_id, subject, address, locale, tenant_name, subscribed_at)
           VALUES ($1, 'user-x', 'x@example.test', 'en', 'North', now())`,
          [other],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe('the languages', () => {
  it('stores a subscription and its email in each of them (docs/adr/0056)', async () => {
    for (const locale of LOCALES) {
      const tenant = randomUUID();
      await useCases().subscribe(tenant, alice, { locale, tenantName: 'North' });
      expect((await useCases().subscription(tenant, alice))?.locale).toBe(locale);
      expect(await notify(tenant, planChanged())).toBe('notified');
      const stored = await withTenantTransaction(app(), tenant, (client) =>
        client.query<{ locale: string }>('SELECT locale FROM email_deliveries'),
      );
      expect(stored.rows).toEqual([{ locale }]);
      await expect(
        withTenantTransaction(app(), tenant, (client) =>
          client.query("UPDATE email_deliveries SET locale = 'fr'"),
        ),
      ).rejects.toThrow(/check constraint/);
    }
  });
});

describe('notifications from events', () => {
  it('stores one notification per event and queues one email per subscriber', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    await useCases().subscribe(tenant, bob, { locale: 'de', tenantName: 'Nord' });
    const notification = planChanged();
    expect(await notify(tenant, notification)).toBe('notified');
    expect(await notify(tenant, notification)).toBe('duplicate');
    expect(await useCases().recent(tenant, 10)).toEqual([notification]);
    expect(await deliveriesOf(tenant)).toEqual([
      {
        subject: 'user-alice',
        status: 'pending',
        attempts: 0,
        last_error: null,
        failure: null,
        sent_at: null,
        next_attempt_at: START,
      },
      {
        subject: 'user-bob',
        status: 'pending',
        attempts: 0,
        last_error: null,
        failure: null,
        sent_at: null,
        next_attempt_at: START,
      },
    ]);
  });

  it('the same event id is a notification of each tenant it was published for', async () => {
    const [tenant, other] = [randomUUID(), randomUUID()];
    const notification = planChanged();
    expect(await notify(tenant, notification)).toBe('notified');
    expect(await notify(other, notification)).toBe('notified');
  });

  it('reads both kinds back with their facts, newest first, up to the limit', async () => {
    const tenant = randomUUID();
    const older = planChanged(new Date(START.getTime() - 60_000));
    const newer: Notification = {
      id: randomUUID(),
      kind: 'limit-reached',
      params: { meter: 'members', limit: 3 },
      occurredAt: START,
    };
    await notify(tenant, older);
    await notify(tenant, newer);
    expect(await useCases().recent(tenant, 10)).toEqual([newer, older]);
    expect(await useCases().recent(tenant, 1)).toEqual([newer]);
  });

  it('a member who left loses their subscription and the emails not sent', async () => {
    const tenant = randomUUID();
    await membership(tenant, alice.subject, 1, true);
    await useCases().subscribe(tenant, alice, north);
    await useCases().subscribe(tenant, bob, north);
    await notify(tenant, planChanged());
    await membership(tenant, alice.subject, 2, false);
    expect(await useCases().subscription(tenant, alice)).toBeUndefined();
    expect((await deliveriesOf(tenant)).map((row) => row.subject)).toEqual(['user-bob']);
    // Their subscription in another tenant stays.
    const other = randomUUID();
    await useCases().subscribe(other, alice, north);
    await membership(tenant, alice.subject, 3, false);
    expect(await useCases().subscription(other, alice)).toBeDefined();
  });

  it('refuses a subscription after the removal until a later member.added', async () => {
    const tenant = randomUUID();
    await membership(tenant, alice.subject, 2, false);
    await expect(useCases().subscribe(tenant, alice, north)).rejects.toThrow(NotAMemberError);
    expect(await useCases().subscription(tenant, alice)).toBeUndefined();
    // Late: version 1 is older than the removal.
    await membership(tenant, alice.subject, 1, true);
    await expect(useCases().subscribe(tenant, alice, north)).rejects.toThrow(NotAMemberError);
    await membership(tenant, alice.subject, 3, true);
    await useCases().subscribe(tenant, alice, north);
    // A late removal (2) leaves the subscription made under version 3.
    await membership(tenant, alice.subject, 2, false);
    expect(await useCases().subscription(tenant, alice)).toBeDefined();
  });

  it('a removal waits for a subscribe in progress, then removes its subscription', async () => {
    const tenant = randomUUID();
    await membership(tenant, alice.subject, 1, true);
    const store = postgresNotificationStore(app());
    // The removal's transaction holds the membership row: the subscribe waits for it.
    const removalHeld = signal();
    const removalRecorded = signal();
    const removal = withTenantTransaction(app(), tenant, async (client) => {
      const inbox = postgresNotificationInbox(client, tenant);
      await inbox.recordMembership(alice.subject, 2, false);
      removalRecorded.fire();
      await removalHeld.promise;
      await inbox.removeSubscriptionsBefore(alice.subject, 2);
    });
    await removalRecorded.promise;
    const subscribing = useCases().subscribe(tenant, alice, north);
    try {
      expect(await stillWaiting(subscribing)).toBe(true);
    } finally {
      removalHeld.fire();
    }
    await removal;
    await expect(subscribing).rejects.toThrow(NotAMemberError);
    expect(await store.subscription(tenant, alice.subject)).toBeUndefined();
  });

  it('a removal during a subscribe waits for it, then removes its subscription', async () => {
    const tenant = randomUUID();
    await membership(tenant, alice.subject, 1, true);
    const read = signal();
    const proceed = signal();
    // The subscribe pauses after reading the membership, before it writes the subscription.
    const store = postgresNotificationStore(
      pausingPool(/FROM memberships WHERE subject/, async () => {
        read.fire();
        await proceed.promise;
      }),
    );
    const subscribing = store.subscribe(tenant, {
      subject: alice.subject,
      address: alice.email,
      locale: 'en',
      tenantName: 'North',
      subscribedAt: START,
    });
    await read.promise;
    const removal = membership(tenant, alice.subject, 2, false);
    try {
      expect(await stillWaiting(removal)).toBe(true);
    } finally {
      proceed.fire();
    }
    expect(await subscribing).toBe('subscribed');
    await removal;
    expect(await useCases().subscription(tenant, alice)).toBeUndefined();
  });

  it('a removal does not wait for an email being sent, which is then not tried again', async () => {
    const tenant = randomUUID();
    await membership(tenant, alice.subject, 1, true);
    await useCases().subscribe(tenant, alice, north);
    await notify(tenant, planChanged());
    const [ref] = await dueOf([tenant], START);
    if (ref === undefined) throw new Error('nothing due');
    const queue = postgresDeliveryQueue(app());
    const sending = signal();
    const sent = signal();
    // A slow send: the dispatcher holds the delivery's row the whole time.
    const attempt = queue.attempt(ref, START, async () => {
      sending.fire();
      await sent.promise;
      return {
        status: 'pending',
        attempts: 1,
        nextAttemptAt: new Date(START.getTime() + FIRST_RETRY_DELAY_MS),
        error: 'Error (ETIMEDOUT)',
      };
    });
    await sending.promise;
    const removal = membership(tenant, alice.subject, 2, false);
    try {
      expect(await stillWaiting(removal)).toBe(false);
    } finally {
      sent.fire();
    }
    await removal;
    await attempt;
    expect(await useCases().subscription(tenant, alice)).toBeUndefined();
    // Due again without a subscription: dropped, not sent.
    const later = new Date(START.getTime() + FIRST_RETRY_DELAY_MS);
    expect(await queue.attempt(ref, later, () => Promise.reject(new Error('sent')))).toBe(
      'skipped',
    );
    expect(await deliveriesOf(tenant)).toEqual([]);
  });

  it('a removal waits for an event that is queueing emails, then removes them too', async () => {
    const tenant = randomUUID();
    await membership(tenant, alice.subject, 1, true);
    await useCases().subscribe(tenant, alice, north);
    const notification = planChanged();
    const read = signal();
    const proceed = signal();
    const event = withTenantTransaction(app(), tenant, async (client) => {
      const inbox = postgresNotificationInbox(client, tenant);
      await inbox.add(notification);
      const subscriptions = await inbox.subscriptions();
      read.fire();
      await proceed.promise;
      await inbox.queueEmails(notification.id, subscriptions, START);
    });
    await read.promise;
    const removal = membership(tenant, alice.subject, 2, false);
    try {
      expect(await stillWaiting(removal)).toBe(true);
    } finally {
      proceed.fire();
    }
    await event;
    await removal;
    expect(await deliveriesOf(tenant)).toEqual([]);
  });

  it('an unsubscribe waits for an event that is queueing emails, then removes them too', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    const notification = planChanged();
    const read = signal();
    const proceed = signal();
    // The event's transaction, paused between reading the subscriptions and queueing the emails.
    const event = withTenantTransaction(app(), tenant, async (client) => {
      const inbox = postgresNotificationInbox(client, tenant);
      await inbox.add(notification);
      const subscriptions = await inbox.subscriptions();
      read.fire();
      await proceed.promise;
      await inbox.queueEmails(notification.id, subscriptions, START);
    });
    await read.promise;
    const unsubscribing = useCases().unsubscribe(tenant, alice);
    try {
      expect(await stillWaiting(unsubscribing)).toBe(true);
    } finally {
      proceed.fire();
    }
    await event;
    await unsubscribing;
    expect(await deliveriesOf(tenant)).toEqual([]);
  });
});

describe('a change of what someone may do (docs/adr/0069)', () => {
  /** As the consumer does with an access event, when only `readers` may still read. */
  const accessChanged = (tenantId: string, readers: string[], subject?: string): Promise<void> =>
    withTenantTransaction(app(), tenantId, (client) =>
      useCases(START, () => Promise.resolve(new Set(readers))).accessChanged(
        postgresNotificationInbox(client, tenantId),
        tenantId,
        subject,
      ),
    );

  it('ends the subscription of who may no longer read, with the emails not sent', async () => {
    const [tenant, other] = [randomUUID(), randomUUID()];
    for (const each of [tenant, other]) {
      await useCases().subscribe(each, alice, north);
      await useCases().subscribe(each, bob, north);
      await notify(each, planChanged());
    }
    // An event about alice, who may still read, and then one about the role bob had.
    await accessChanged(tenant, [alice.subject], alice.subject);
    expect(await deliveriesOf(tenant)).toHaveLength(2);
    await accessChanged(tenant, [alice.subject]);
    expect(await useCases().subscription(tenant, bob)).toBeUndefined();
    expect(await useCases().subscription(tenant, alice)).toBeDefined();
    expect((await deliveriesOf(tenant)).map((each) => each.subject)).toEqual([alice.subject]);
    // The same people in another tenant keep theirs.
    expect(await deliveriesOf(other)).toHaveLength(2);
  });

  it('keeps a subscription made again while the access service was asked', async () => {
    const tenant = randomUUID();
    const again = new Date(START.getTime() + 1000);
    await useCases().subscribe(tenant, bob, north);
    await withTenantTransaction(app(), tenant, (client) =>
      useCases(START, async () => {
        await useCases(again).subscribe(tenant, bob, north);
        await notify(tenant, planChanged());
        return new Set<string>();
      }).accessChanged(postgresNotificationInbox(client, tenant), tenant, bob.subject),
    );
    expect((await useCases().subscription(tenant, bob))?.subscribedAt).toEqual(again);
    expect(await deliveriesOf(tenant)).toHaveLength(1);
  });

  it('lets two changes of one role end the same subscriptions at once', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    await useCases().subscribe(tenant, bob, north);
    // Both have read the subscribers before either ends one.
    let asked = 0;
    const both = signal();
    const change = (): Promise<void> =>
      withTenantTransaction(app(), tenant, (client) =>
        useCases(START, async () => {
          asked += 1;
          if (asked === 2) both.fire();
          await both.promise;
          return new Set<string>();
        }).accessChanged(postgresNotificationInbox(client, tenant), tenant),
      );
    await Promise.all([change(), change()]);
    expect(await useCases().subscription(tenant, alice)).toBeUndefined();
    expect(await useCases().subscription(tenant, bob)).toBeUndefined();
  });
});

describe('subscriptions', () => {
  it('stores the verified address, and replaces it on a new subscription', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    await useCases(new Date(START.getTime() + 1000)).subscribe(
      tenant,
      { ...alice, email: 'alice.new@example.test' },
      { locale: 'de', tenantName: 'Nord' },
    );
    expect(await useCases().subscription(tenant, alice)).toEqual({
      subject: 'user-alice',
      address: 'alice.new@example.test',
      locale: 'de',
      tenantName: 'Nord',
      subscribedAt: new Date(START.getTime() + 1000),
    });
  });

  it('unsubscribing drops the emails not sent and keeps those sent', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    await notify(tenant, planChanged());
    const sender = recordingSender();
    await dispatchDue({ queue: queueOf([tenant]), sender, clock: () => START, links });
    await notify(tenant, planChanged());
    await useCases().unsubscribe(tenant, alice);
    expect((await deliveriesOf(tenant)).map((row) => row.status)).toEqual(['sent']);
  });

  it('refuses an address, language or name outside the table’s checks', async () => {
    const tenant = randomUUID();
    const store = postgresNotificationStore(app());
    const valid = {
      ...alice,
      address: 'alice@example.test',
      locale: 'en',
      tenantName: 'North',
    } as const;
    for (const subscription of [
      { ...valid, address: 'no-at-sign' },
      { ...valid, tenantName: '' },
    ]) {
      await expect(
        store.subscribe(tenant, { ...subscription, subscribedAt: START }),
      ).rejects.toThrow(/check constraint/);
    }
    await expect(
      withTenantTransaction(app(), tenant, (client) =>
        client.query(
          `INSERT INTO email_subscriptions (tenant_id, subject, address, locale, tenant_name, subscribed_at)
           VALUES ($1, 'user-x', 'x@example.test', 'fr', 'North', now())`,
          [tenant],
        ),
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe('the delivery queue', () => {
  it('sends a due email once and records it sent', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    await notify(tenant, planChanged());
    const sender = recordingSender();
    const queue = queueOf([tenant]);
    await dispatchDue({ queue, sender, clock: () => START, links });
    await dispatchDue({ queue, sender, clock: () => START, links });
    expect(sender.sent).toEqual([
      {
        to: 'alice@example.test',
        subject: 'North: plan changed to standard',
        text: expect.stringContaining('The plan of North changed from free to standard.') as string,
        idempotencyKey: expect.stringMatching(
          new RegExp(`^notification/${tenant}/.+/user-alice$`),
        ) as string,
        unsubscribeUrl: expect.stringMatching(
          /^http:\/\/localhost:3000\/api\/unsubscribe\?token=[\w-]+\.[\w-]+$/,
        ) as string,
        repeatable: true,
      },
    ]);
    expect(await deliveriesOf(tenant)).toMatchObject([
      { status: 'sent', attempts: 1, sent_at: START, last_error: null },
    ]);
  });

  it('keeps a failed email due later, then gives up after the last attempt', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    await notify(tenant, planChanged());
    const queue = queueOf([tenant]);
    const sender = recordingSender();
    sender.fail = Object.assign(new Error('greeting never received'), { code: 'ETIMEDOUT' });
    let now = START;
    await dispatchDue({ queue, sender, clock: () => now, links });
    expect(await deliveriesOf(tenant)).toMatchObject([
      {
        status: 'pending',
        attempts: 1,
        last_error: 'Error (ETIMEDOUT)',
        next_attempt_at: new Date(START.getTime() + FIRST_RETRY_DELAY_MS),
      },
    ]);
    expect(await dueOf([tenant], START)).toEqual([]);
    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const [row] = await deliveriesOf(tenant);
      now = row?.next_attempt_at ?? START;
      await dispatchDue({ queue, sender, clock: () => now, links });
    }
    expect(await deliveriesOf(tenant)).toMatchObject([
      { status: 'failed', attempts: MAX_ATTEMPTS, sent_at: null, failure: 'exhausted' },
    ]);
    expect(await dueOf([tenant], new Date(now.getTime() + 86_400_000))).toEqual([]);
  });

  it('lets one dispatcher send an email while another skips it', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    await notify(tenant, planChanged());
    const [ref] = await dueOf([tenant], START);
    if (ref === undefined) throw new Error('nothing due');
    const queue = postgresDeliveryQueue(app());
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: (() => void) | undefined;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const first = queue.attempt(ref, START, async () => {
      entered?.();
      await held;
      return { status: 'sent', attempts: 1, at: START };
    });
    await inside;
    let second;
    try {
      second = await queue.attempt(ref, START, () =>
        Promise.resolve({ status: 'sent', attempts: 1, at: START }),
      );
    } finally {
      // Always, so a failure here does not leave the first transaction (and the pool) waiting.
      release?.();
    }
    expect(await first).toMatchObject({ status: 'sent' });
    expect(second).toBe('skipped');
    // Once sent, it is not due any more.
    expect(
      await queue.attempt(ref, START, () =>
        Promise.resolve({ status: 'sent', attempts: 2, at: START }),
      ),
    ).toBe('skipped');
  });

  it('keeps a delivery sent only with its time, and failed or pending without one', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    await notify(tenant, planChanged());
    for (const change of [
      `UPDATE email_deliveries SET status = 'sent'`,
      `UPDATE email_deliveries SET sent_at = now()`,
      `UPDATE email_deliveries SET status = 'lost'`,
    ]) {
      await expect(
        withTenantTransaction(app(), tenant, (client) => client.query(change)),
      ).rejects.toThrow(/check constraint/);
    }
  });

  it('gives up at once an email whose notification cannot be read, and sends the others', async () => {
    const tenant = randomUUID();
    await useCases().subscribe(tenant, alice, north);
    await notify(tenant, planChanged());
    // bob subscribes after that notification: his only email is the one below.
    await useCases().subscribe(tenant, bob, north);
    // A kind this code no longer knows, as a later version might have left it.
    const retired = randomUUID();
    await withTenantTransaction(app(), tenant, async (client) => {
      await client.query(
        `INSERT INTO notifications (tenant_id, id, kind, params, occurred_at)
         VALUES ($1, $2, 'retired-kind', '{}', $3)`,
        [tenant, retired, START],
      );
      await client.query(
        `INSERT INTO email_deliveries
           (tenant_id, notification_id, subject, address, locale, tenant_name, next_attempt_at)
         VALUES ($1, $2, 'user-bob', 'bob@example.test', 'en', 'North', $3)`,
        [tenant, retired, START],
      );
    });
    const sender = recordingSender();
    expect(
      await dispatchDue({ queue: queueOf([tenant]), sender, clock: () => START, links }),
    ).toEqual({
      sent: 1,
      retrying: 0,
      failed: 1,
      errors: 0,
    });
    expect(await deliveriesOf(tenant)).toMatchObject([
      { subject: 'user-alice', status: 'sent' },
      {
        subject: 'user-bob',
        status: 'failed',
        attempts: 0,
        last_error: UNREADABLE,
        failure: 'permanent',
      },
    ]);
    expect(await dueOf([tenant], START)).toEqual([]);
  });

  it("an unsubscribe in one tenant leaves another tenant's emails due", async () => {
    const [tenant, other] = [randomUUID(), randomUUID()];
    for (const id of [tenant, other]) {
      await useCases().subscribe(id, alice, north);
      await notify(id, planChanged());
    }
    await useCases().unsubscribe(tenant, alice);
    expect(await deliveriesOf(tenant)).toEqual([]);
    expect((await deliveriesOf(other)).map((row) => row.status)).toEqual(['pending']);
  });

  it('refuses a queued email to an address of the wrong shape', async () => {
    const tenant = randomUUID();
    const notification = planChanged();
    await notify(tenant, notification);
    await expect(
      withTenantTransaction(app(), tenant, (client) =>
        client.query(
          `INSERT INTO email_deliveries
             (tenant_id, notification_id, subject, address, locale, tenant_name, next_attempt_at)
           VALUES ($1, $2, 'user-x', 'two@at@example.test', 'en', 'North', now())`,
          [tenant, notification.id],
        ),
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it('uses the partial index for the due query', async () => {
    const plan = await withSettingsTransaction(
      app(),
      { [DISPATCHER_SETTING]: 'on' },
      async (client) => {
        // A small table: without this the planner may scan it whole, which proves nothing.
        await client.query('SET LOCAL enable_seqscan = off');
        const result = await client.query<{ 'QUERY PLAN': string }>(
          `EXPLAIN SELECT tenant_id, notification_id, subject FROM email_deliveries
            WHERE status = 'pending' AND next_attempt_at <= $1
            ORDER BY next_attempt_at, tenant_id, notification_id, subject LIMIT 20`,
          [START],
        );
        return result.rows.map((row) => row['QUERY PLAN']).join('\n');
      },
    );
    expect(plan).toContain('email_deliveries_due_idx');
  });
});
