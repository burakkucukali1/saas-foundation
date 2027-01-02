import { describe, expect, it } from 'vitest';
import { DISPATCH_BATCH, RENDER_FAILED } from '../src/application/email-sender.ts';
import {
  dispatchDue,
  NotAMemberError,
  NoVerifiedEmailError,
  notificationUseCases,
  type DeliveryQueue,
  PageSizeError,
  type StoredSubscription,
} from '../src/application/notifications.ts';
import {
  FIRST_RETRY_DELAY_MS,
  MAX_ATTEMPTS,
  PAGE_SIZE,
  type Notification,
} from '../src/domain/notification.ts';
import { LINK_LIFETIME_MS } from '../src/application/unsubscribe.ts';
import { inMemoryNotifications, recordingSender } from './support/in-memory-notifications.ts';
import { links, testTokens, WEB_APP } from './support/unsubscribe.ts';

const NORTH = '0a0a0a0a-0000-4000-8000-00000000000a';
const SOUTH = '0b0b0b0b-0000-4000-8000-00000000000b';
const START = new Date('2026-12-19T10:00:00.000Z');

function setup(): ReturnType<typeof inMemoryNotifications> & {
  readonly clock: { now: Date };
  readonly useCases: ReturnType<typeof notificationUseCases>;
  /** Who may not read the notifications any more, and every question to the access service. */
  readonly access: { readonly denied: Set<string>; readonly asked: unknown[]; fail: boolean };
} {
  const memory = inMemoryNotifications();
  const clock = { now: START };
  const access = { denied: new Set<string>(), asked: [] as unknown[], fail: false };
  const useCases = notificationUseCases({
    store: memory.store,
    readersAmong: (tenantId, subjects) => {
      access.asked.push([tenantId, ...subjects]);
      if (access.fail) return Promise.reject(new Error('no answer'));
      return Promise.resolve(new Set(subjects.filter((each) => !access.denied.has(each))));
    },
    clock: () => clock.now,
  });
  return { ...memory, clock, useCases, access };
}

function planChanged(id: string, occurredAt = START): Notification {
  return {
    id,
    kind: 'plan-changed',
    params: { plan: 'standard', previousPlan: 'free' },
    occurredAt,
  };
}

const alice = { subject: 'user-alice', email: 'alice@example.test' };
const bob = { subject: 'user-bob', email: 'bob@example.test' };
const choice = { locale: 'en', tenantName: 'North' } as const;

describe('notify', () => {
  it('stores the notification and queues one email for each subscriber, due now', async () => {
    const { useCases, store, inboxFor, deliveries } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.subscribe(NORTH, bob, { locale: 'de', tenantName: 'Nord' });
    expect(await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'))).toBe('notified');
    expect(await store.recent(NORTH, 10)).toEqual([planChanged('n-1')]);
    expect(
      deliveries.map(({ subject, address, locale, tenantName, status, nextAttemptAt }) => ({
        subject,
        address,
        locale,
        tenantName,
        status,
        nextAttemptAt,
      })),
    ).toEqual([
      {
        subject: 'user-alice',
        address: 'alice@example.test',
        locale: 'en',
        tenantName: 'North',
        status: 'pending',
        nextAttemptAt: START,
      },
      {
        subject: 'user-bob',
        address: 'bob@example.test',
        locale: 'de',
        tenantName: 'Nord',
        status: 'pending',
        nextAttemptAt: START,
      },
    ]);
  });

  it('stores a notification without emails when nobody subscribed', async () => {
    const { useCases, store, inboxFor, deliveries } = setup();
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    expect(await store.recent(NORTH, 10)).toHaveLength(1);
    expect(deliveries).toEqual([]);
  });

  it('handles the same event once: no second notification, no second email', async () => {
    const { useCases, store, inboxFor, deliveries } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    expect(await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'))).toBe('duplicate');
    expect(await store.recent(NORTH, 10)).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
  });

  it("emails only the tenant's own subscribers", async () => {
    const { useCases, inboxFor, deliveries } = setup();
    await useCases.subscribe(SOUTH, bob, { locale: 'en', tenantName: 'South' });
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    expect(deliveries).toEqual([]);
    expect(await useCases.recent(SOUTH, 10)).toEqual([]);
  });
});

describe('subscriptions', () => {
  it('subscribes the caller at the verified address of their token', async () => {
    const { useCases } = setup();
    const subscription = await useCases.subscribe(NORTH, alice, choice);
    expect(subscription).toEqual<StoredSubscription>({
      subject: 'user-alice',
      address: 'alice@example.test',
      locale: 'en',
      tenantName: 'North',
      subscribedAt: START,
    });
    expect(await useCases.subscription(NORTH, alice)).toEqual(subscription);
    expect(await useCases.subscription(SOUTH, alice)).toBeUndefined();
  });

  it('refuses a caller without a verified address', async () => {
    const { useCases } = setup();
    await expect(useCases.subscribe(NORTH, { subject: 'user-x' }, choice)).rejects.toThrow(
      NoVerifiedEmailError,
    );
    expect(await useCases.subscription(NORTH, { subject: 'user-x' })).toBeUndefined();
  });

  it('replaces a subscription with a new address and language', async () => {
    const { useCases } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.subscribe(
      NORTH,
      { ...alice, email: 'alice.new@example.test' },
      { locale: 'de', tenantName: 'Nord' },
    );
    expect(await useCases.subscription(NORTH, alice)).toMatchObject({
      address: 'alice.new@example.test',
      locale: 'de',
      tenantName: 'Nord',
    });
  });

  it('unsubscribing drops the emails not sent yet and keeps those sent', async () => {
    const { useCases, inboxFor, deliveries, queue, clock } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    const sender = recordingSender();
    await dispatchDue({ queue, sender, clock: () => clock.now, links });
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-2'));
    await useCases.unsubscribe(NORTH, alice);
    expect(deliveries.map((d) => [d.notificationId, d.status])).toEqual([['n-1', 'sent']]);
    expect(await useCases.subscription(NORTH, alice)).toBeUndefined();
  });

  it('a member who left loses their subscription, with its pending emails', async () => {
    const { useCases, inboxFor, deliveries } = setup();
    await useCases.memberAdded(inboxFor(undefined, NORTH), alice.subject, 1);
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    await useCases.memberRemoved(inboxFor(undefined, NORTH), alice.subject, 2);
    expect(await useCases.subscription(NORTH, alice)).toBeUndefined();
    expect(deliveries).toEqual([]);
  });

  it('removes a subscription made before the member.added arrived', async () => {
    const { useCases, inboxFor } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.memberRemoved(inboxFor(undefined, NORTH), alice.subject, 1);
    expect(await useCases.subscription(NORTH, alice)).toBeUndefined();
  });

  it('refuses a subscription of a member who left, until they are added again', async () => {
    const { useCases, inboxFor, subscriptions } = setup();
    await useCases.memberAdded(inboxFor(undefined, NORTH), alice.subject, 1);
    await useCases.memberRemoved(inboxFor(undefined, NORTH), alice.subject, 2);
    await expect(useCases.subscribe(NORTH, alice, choice)).rejects.toThrow(NotAMemberError);
    expect(subscriptions.get(NORTH)?.size ?? 0).toBe(0);
    await useCases.memberAdded(inboxFor(undefined, NORTH), alice.subject, 3);
    await expect(useCases.subscribe(NORTH, alice, choice)).resolves.toMatchObject({
      address: alice.email,
    });
  });

  it('keeps a subscription made after the member came back, whatever arrives late', async () => {
    const { useCases, inboxFor } = setup();
    await useCases.memberRemoved(inboxFor(undefined, NORTH), alice.subject, 2);
    await useCases.memberAdded(inboxFor(undefined, NORTH), alice.subject, 3);
    await useCases.subscribe(NORTH, alice, choice);
    // Late: the removal (2) and the first added (1) are older than the subscription's version 3.
    await useCases.memberRemoved(inboxFor(undefined, NORTH), alice.subject, 2);
    await useCases.memberAdded(inboxFor(undefined, NORTH), alice.subject, 1);
    expect(await useCases.subscription(NORTH, alice)).toBeDefined();
  });

  it('drops an email due again after its subscription ended, without sending it', async () => {
    const { useCases, inboxFor, queue, deliveries, clock, subscriptions } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    // As when the unsubscribe skipped the email the dispatcher was sending.
    subscriptions.get(NORTH)?.delete(alice.subject);
    const sender = recordingSender();
    expect(await dispatchDue({ queue, sender, clock: () => clock.now, links })).toEqual({
      sent: 0,
      retrying: 0,
      failed: 0,
      errors: 0,
    });
    expect(sender.sent).toEqual([]);
    expect(deliveries).toEqual([]);
  });

  it("a member's removal in one tenant leaves their subscription in another", async () => {
    const { useCases, inboxFor } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.subscribe(SOUTH, alice, { locale: 'en', tenantName: 'South' });
    await useCases.memberRemoved(inboxFor(undefined, NORTH), alice.subject, 5);
    expect(await useCases.subscription(NORTH, alice)).toBeUndefined();
    expect(await useCases.subscription(SOUTH, alice)).toBeDefined();
  });

  it('unsubscribing in one tenant leaves the subscription and emails of another', async () => {
    const { useCases, inboxFor, deliveries } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.subscribe(SOUTH, alice, { locale: 'en', tenantName: 'South' });
    await useCases.notify(inboxFor(undefined, SOUTH), planChanged('s-1'));
    await useCases.unsubscribe(NORTH, alice);
    expect(await useCases.subscription(SOUTH, alice)).toBeDefined();
    expect(deliveries.map((d) => [d.tenantId, d.status])).toEqual([[SOUTH, 'pending']]);
  });
});

describe('a change of what someone may do (docs/adr/0069)', () => {
  it('ends the subscription of who may no longer read, with the emails not sent', async () => {
    const { useCases, inboxFor, deliveries, access } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.subscribe(NORTH, bob, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    access.denied.add(bob.subject);
    await useCases.accessChanged(inboxFor(undefined, NORTH), NORTH, bob.subject);
    // Only bob is asked about: the event names him.
    expect(access.asked).toEqual([[NORTH, bob.subject]]);
    expect(await useCases.subscription(NORTH, bob)).toBeUndefined();
    expect(await useCases.subscription(NORTH, alice)).toBeDefined();
    expect(deliveries.map((each) => each.subject)).toEqual([alice.subject]);
  });

  it('looks at every subscriber of the tenant when a role changed, and at no other tenant', async () => {
    const { useCases, inboxFor, access } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.subscribe(NORTH, bob, choice);
    await useCases.subscribe(SOUTH, bob, { locale: 'en', tenantName: 'South' });
    access.denied.add(bob.subject);
    await useCases.accessChanged(inboxFor(undefined, NORTH), NORTH);
    expect(access.asked).toEqual([[NORTH, alice.subject, bob.subject]]);
    expect(await useCases.subscription(NORTH, alice)).toBeDefined();
    expect(await useCases.subscription(NORTH, bob)).toBeUndefined();
    expect(await useCases.subscription(SOUTH, bob)).toBeDefined();
  });

  it('asks nothing when nobody concerned has a subscription', async () => {
    const { useCases, inboxFor, access } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.accessChanged(inboxFor(undefined, NORTH), NORTH, bob.subject);
    await useCases.accessChanged(inboxFor(undefined, SOUTH), SOUTH);
    expect(access.asked).toEqual([]);
  });

  it('fails, so that the event is tried again, when the access service gives no answer', async () => {
    const { useCases, inboxFor, access } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    access.fail = true;
    await expect(
      useCases.accessChanged(inboxFor(undefined, NORTH), NORTH, alice.subject),
    ).rejects.toThrow('no answer');
    expect(await useCases.subscription(NORTH, alice)).toBeDefined();
  });
});

describe('recent', () => {
  it('lists newest first, up to the limit', async () => {
    const { useCases, inboxFor } = setup();
    for (const [id, minute] of [
      ['n-1', 1],
      ['n-3', 3],
      ['n-2', 2],
    ] as const) {
      await useCases.notify(
        inboxFor(undefined, NORTH),
        planChanged(id, new Date(START.getTime() + minute * 60_000)),
      );
    }
    expect((await useCases.recent(NORTH, 2)).map((n) => n.id)).toEqual(['n-3', 'n-2']);
  });

  it.each([0, PAGE_SIZE.max + 1, 1.5])('refuses a page size of %d', async (limit) => {
    const { useCases } = setup();
    await expect(useCases.recent(NORTH, limit)).rejects.toThrow(PageSizeError);
  });
});

describe('dispatchDue', () => {
  it('sends each due email once, rendered in its language, and marks it sent', async () => {
    const { useCases, inboxFor, queue, deliveries, clock } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.subscribe(NORTH, bob, { locale: 'de', tenantName: 'Nord' });
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    const sender = recordingSender();
    expect(await dispatchDue({ queue, sender, clock: () => clock.now, links })).toEqual({
      sent: 2,
      retrying: 0,
      failed: 0,
      errors: 0,
    });
    expect(sender.sent.map(({ to, subject }) => ({ to, subject }))).toEqual([
      { to: 'alice@example.test', subject: 'North: plan changed to standard' },
      { to: 'bob@example.test', subject: 'Nord: Tarif auf standard geändert' },
    ]);
    expect(sender.sent.map((each) => each.repeatable)).toEqual([true, true]);
    expect(deliveries.map((d) => [d.status, d.attempts, d.sentAt])).toEqual([
      ['sent', 1, START],
      ['sent', 1, START],
    ]);
    // Nothing is due any more.
    expect(await dispatchDue({ queue, sender, clock: () => clock.now, links })).toEqual({
      sent: 0,
      retrying: 0,
      failed: 0,
      errors: 0,
    });
    expect(sender.sent).toHaveLength(2);
  });

  it('retries a failed email later, then gives up after the last attempt', async () => {
    const { useCases, inboxFor, queue, deliveries, clock } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    const sender = recordingSender();
    sender.fail = Object.assign(
      new Error('connect ECONNREFUSED 10.0.0.1:25 for alice@example.test'),
      {
        code: 'ECONNECTION',
      },
    );
    const round = (): ReturnType<typeof dispatchDue> =>
      dispatchDue({ queue, sender, clock: () => clock.now, links });

    expect(await round()).toEqual({ sent: 0, retrying: 1, failed: 0, errors: 0 });
    const [delivery] = deliveries;
    expect(delivery?.attempts).toBe(1);
    // The error's kind and code only: its message may hold addresses (personal data).
    expect(delivery?.lastError).toBe('Error (ECONNECTION)');
    expect(delivery?.nextAttemptAt).toEqual(new Date(START.getTime() + FIRST_RETRY_DELAY_MS));
    // Not due before its time.
    expect(await round()).toEqual({ sent: 0, retrying: 0, failed: 0, errors: 0 });

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt += 1) {
      clock.now = delivery?.nextAttemptAt ?? START;
      await round();
    }
    expect(delivery?.status).toBe('failed');
    expect(delivery?.attempts).toBe(MAX_ATTEMPTS);
    clock.now = new Date(clock.now.getTime() + 24 * 3_600_000);
    sender.fail = undefined;
    expect(await round()).toEqual({ sent: 0, retrying: 0, failed: 0, errors: 0 });
    expect(sender.sent).toEqual([]);
  });

  it('carries the links that end this subscription, the same on every attempt', async () => {
    const { useCases, inboxFor, queue, clock } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    const first = recordingSender();
    await dispatchDue({
      // As when the provider took the email and the answer was lost: the state is rolled back.
      queue: {
        due: (limit, now) => queue.due(limit, now),
        attempt: (ref, now, work) =>
          queue.attempt(ref, now, async (delivery) => {
            await work(delivery);
            return { status: 'pending', attempts: 1, nextAttemptAt: now, error: 'lost' };
          }),
      },
      sender: first,
      clock: () => clock.now,
      links,
    });
    clock.now = new Date(START.getTime() + 3_600_000);
    const second = recordingSender();
    await dispatchDue({ queue, sender: second, clock: () => clock.now, links });
    expect(first.sent).toHaveLength(1);
    expect(second.sent).toEqual(first.sent);

    const url = new URL(second.sent[0]?.unsubscribeUrl ?? '');
    expect(`${url.origin}${url.pathname}`).toBe(`${WEB_APP}/api/unsubscribe`);
    const token = url.searchParams.get('token') ?? '';
    expect(second.sent[0]?.text).toContain(`${WEB_APP}/unsubscribe?token=${token}`);
    const claim = { tenantId: NORTH, subject: alice.subject };
    const expiry = START.getTime() + LINK_LIFETIME_MS;
    expect(testTokens.read(token, new Date(expiry - 1))).toEqual(claim);
    expect(testTokens.read(token, new Date(expiry))).toBeUndefined();
  });

  it('sends a retried email once the mail server is back', async () => {
    const { useCases, inboxFor, queue, deliveries, clock } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    const sender = recordingSender();
    sender.fail = new Error('down');
    await dispatchDue({ queue, sender, clock: () => clock.now, links });
    sender.fail = undefined;
    clock.now = new Date(START.getTime() + FIRST_RETRY_DELAY_MS);
    expect(await dispatchDue({ queue, sender, clock: () => clock.now, links })).toMatchObject({
      sent: 1,
    });
    expect(deliveries[0]).toMatchObject({ status: 'sent', attempts: 2, lastError: undefined });
  });

  it(`takes at most ${String(DISPATCH_BATCH)} emails a round`, async () => {
    const { useCases, inboxFor, queue, clock } = setup();
    for (let index = 0; index < DISPATCH_BATCH + 5; index += 1) {
      await useCases.subscribe(
        NORTH,
        { subject: `user-${String(index)}`, email: `user${String(index)}@example.test` },
        choice,
      );
    }
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    const sender = recordingSender();
    expect(await dispatchDue({ queue, sender, clock: () => clock.now, links })).toMatchObject({
      sent: DISPATCH_BATCH,
    });
    expect(await dispatchDue({ queue, sender, clock: () => clock.now, links })).toMatchObject({
      sent: 5,
    });
  });

  it('waits twice as long before each further attempt', async () => {
    const { useCases, inboxFor, queue, deliveries, clock } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    const sender = recordingSender();
    sender.fail = new Error('down');
    const delays: number[] = [];
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
      const before = clock.now.getTime();
      await dispatchDue({ queue, sender, clock: () => clock.now, links });
      const next = deliveries[0]?.nextAttemptAt ?? START;
      delays.push((next.getTime() - before) / FIRST_RETRY_DELAY_MS);
      clock.now = next;
    }
    expect(delays).toEqual([1, 2, 4, 8]);
  });

  it('gives up at once an email that cannot be written, and sends the others', async () => {
    const { useCases, inboxFor, queue, deliveries, clock } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    // A kind this code has no text for: a bug, never tried again.
    const unknown = { ...planChanged('n-0'), kind: 'retired-kind' } as unknown as Notification;
    await useCases.notify(inboxFor(undefined, NORTH), unknown);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    const sender = recordingSender();
    expect(await dispatchDue({ queue, sender, clock: () => clock.now, links })).toEqual({
      sent: 1,
      retrying: 0,
      failed: 1,
      errors: 0,
    });
    expect(deliveries.map((d) => [d.notificationId, d.status, d.attempts, d.lastError])).toEqual([
      ['n-0', 'failed', 0, RENDER_FAILED],
      ['n-1', 'sent', 1, undefined],
    ]);
  });

  it('goes on with the round when one attempt cannot be made, and counts it', async () => {
    const { useCases, inboxFor, queue, clock } = setup();
    await useCases.subscribe(NORTH, alice, choice);
    await useCases.subscribe(NORTH, bob, choice);
    await useCases.notify(inboxFor(undefined, NORTH), planChanged('n-1'));
    const broken: DeliveryQueue = {
      due: (limit, now) => queue.due(limit, now),
      attempt: (ref, now, work) =>
        ref.subject === alice.subject
          ? Promise.reject(new Error('connection lost'))
          : queue.attempt(ref, now, work),
    };
    const sender = recordingSender();
    expect(await dispatchDue({ queue: broken, sender, clock: () => clock.now, links })).toEqual({
      sent: 1,
      retrying: 0,
      failed: 0,
      errors: 1,
    });
    expect(sender.sent.map((m) => m.to)).toEqual([bob.email]);
  });
});
