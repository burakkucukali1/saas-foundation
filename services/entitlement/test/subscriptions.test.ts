import { parseEnvelope, PermanentEventError, type HandlerContext } from '@workspace/messaging';
import { describe, expect, it } from 'vitest';
import type { OutgoingEvent } from '../src/application/events.ts';
import {
  planOfSubscription,
  subscriptionUseCases,
  type SubscriptionChange,
  type SubscriptionWriter,
} from '../src/application/subscriptions.ts';
import { subscriptionHandlers } from '../src/presentation/messaging/subscription-handlers.ts';

// The use case with a writer in memory, and the mapping of billing's event to it. The PostgreSQL
// writer is tested in test-integration/; the consumer itself in packages/messaging.

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const NOW = new Date('2026-12-15T10:00:00.000Z');

function tenant(state: { planKey?: string; members?: number } = {}) {
  const held = { planKey: state.planKey, members: state.members ?? 0, version: 0 };
  const events: OutgoingEvent[] = [];
  const writer: SubscriptionWriter = {
    applyVersion(version) {
      if (version <= held.version) return Promise.resolve(false);
      held.version = version;
      return Promise.resolve(true);
    },
    assignPlan(_periodStart, decide) {
      const decision = decide({ planKey: held.planKey, members: held.members, counters: {} });
      if (decision.write !== undefined) {
        held.planKey = decision.write.value;
        events.push(...decision.write.events);
      }
      return Promise.resolve(decision.result);
    },
  };
  return { held, events, writer };
}

const subscriptions = subscriptionUseCases({ clock: () => NOW });
const paid = (version: number): SubscriptionChange => ({ plan: 'team', status: 'active', version });

describe('a subscription reported by billing', () => {
  it('puts the tenant on the plan it pays for, and raises the members limit', async () => {
    const { held, events, writer } = tenant({ planKey: 'solo', members: 1 });
    expect(await subscriptions.subscriptionChanged(writer, paid(1), 'evt-1')).toEqual({
      plan: 'team',
      previousPlan: 'solo',
      changed: true,
    });
    expect(held.planKey).toBe('team');
    expect(events.map(({ type, payload }) => [type, payload])).toEqual([
      [
        'entitlement.plan.changed.v1',
        { plan: 'team', previousPlan: 'solo', actor: { kind: 'system' } },
      ],
    ]);
  });

  it('names who changed the subscription as who changed the plan', async () => {
    const { events, writer } = tenant({ planKey: 'solo' });
    const actor = { kind: 'user', subject: 'user-a' } as const;
    await subscriptions.subscriptionChanged(writer, { ...paid(1), actor }, 'evt-1');
    expect(events.map(({ payload }) => payload)).toEqual([
      { plan: 'team', previousPlan: 'solo', actor },
    ]);
  });

  it('keeps the plan while a renewal is past due, and goes back to the default when it ends', async () => {
    const { held, writer } = tenant({ planKey: 'solo' });
    await subscriptions.subscriptionChanged(writer, paid(1), 'evt-1');
    await subscriptions.subscriptionChanged(
      writer,
      { plan: 'team', status: 'past-due', version: 2 },
      'evt-2',
    );
    expect(held.planKey).toBe('team');
    await subscriptions.subscriptionChanged(
      writer,
      { plan: null, status: 'ended', version: 3 },
      'evt-3',
    );
    expect(held.planKey).toBe('free');
  });

  it('removes nobody on a downgrade below the members in use: it reports the limit reached', async () => {
    const { held, events, writer } = tenant({ planKey: 'team', members: 4 });
    await subscriptions.subscriptionChanged(
      writer,
      { plan: null, status: 'ended', version: 1 },
      'evt-1',
    );
    expect(held.members).toBe(4);
    expect(events.map(({ type, payload }) => [type, payload])).toEqual([
      [
        'entitlement.plan.changed.v1',
        { plan: 'free', previousPlan: 'team', actor: { kind: 'system' } },
      ],
      ['entitlement.limit.reached.v1', { meter: 'members', limit: 3, used: 4 }],
    ]);
  });

  it('ignores a change older than one it applied', async () => {
    const { held, writer } = tenant({ planKey: 'solo' });
    await subscriptions.subscriptionChanged(
      writer,
      { plan: null, status: 'ended', version: 2 },
      'evt-2',
    );
    expect(await subscriptions.subscriptionChanged(writer, paid(1), 'evt-1')).toBe('stale');
    expect(held.planKey).toBe('free');
  });

  it('applies a version once: the same version again is stale', async () => {
    const { held, events, writer } = tenant({ planKey: 'solo' });
    await subscriptions.subscriptionChanged(writer, paid(1), 'evt-1');
    held.planKey = 'solo';
    expect(await subscriptions.subscriptionChanged(writer, paid(1), 'evt-1-again')).toBe('stale');
    expect(held.planKey).toBe('solo');
    expect(events).toHaveLength(1);
  });

  it('takes an ended subscription as the default plan, whatever plan it names', () => {
    expect(planOfSubscription({ plan: 'team', status: 'ended', version: 1 })).toBe('free');
    expect(planOfSubscription({ plan: null, status: 'active', version: 1 })).toBe('free');
    expect(() => planOfSubscription({ plan: 'gold', status: 'active', version: 1 })).toThrow(
      /no plan gold/,
    );
  });
});

describe('the billing event handler', () => {
  function envelope(payload: unknown) {
    return parseEnvelope(
      Buffer.from(
        JSON.stringify({
          id: '0f000000-0000-4000-8000-000000000001',
          type: 'billing.subscription.changed.v1',
          tenantId: TENANT,
          correlationId: 'evt-correlated',
          occurredAt: '2026-12-15T10:00:00.000Z',
          payload,
        }),
      ),
    );
  }
  // The handlers pass the client through to writerFor only; nothing here touches it.
  const context: HandlerContext = {
    client: Object.create(null) as HandlerContext['client'],
    logger: Object.create(null) as HandlerContext['logger'],
  };

  it('applies the event to the tenant of its envelope, with its correlation id', async () => {
    const writers = new Map<string, SubscriptionWriter>();
    const seen: { writer: SubscriptionWriter; change: SubscriptionChange; id: string }[] = [];
    const handlers = subscriptionHandlers(
      {
        subscriptionChanged: (writer, change, id) => {
          seen.push({ writer, change, id });
          return Promise.resolve('stale');
        },
      },
      (_client, tenantId) => {
        const { writer } = tenant();
        writers.set(tenantId, writer);
        return writer;
      },
    );
    const handler = handlers['billing.subscription.changed.v1'];
    if (handler === undefined) throw new Error('no handler');
    const event = { plan: 'team', status: 'active', cancelAtPeriodEnd: true, version: 3 };
    const actor = { kind: 'user', subject: 'user-a' };
    await handler.process(envelope({ ...event, actor }), context);
    await handler.process(envelope(event), context);
    const change = { plan: 'team', status: 'active', version: 3 };
    // The second as an event from before docs/adr/0066, which names nobody.
    expect(seen).toMatchObject([
      { change: { ...change, actor }, id: 'evt-correlated' },
      { change, id: 'evt-correlated' },
    ]);
    expect(seen[1]?.change.actor).toBeUndefined();
    expect(seen[1]?.writer).toBe(writers.get(TENANT));
    expect(Object.keys(handlers)).toEqual(['billing.subscription.changed.v1']);
  });

  it('dead-letters a plan this catalog does not have, since no retry can fix it', async () => {
    const handlers = subscriptionHandlers(subscriptions, () => tenant().writer);
    const handler = handlers['billing.subscription.changed.v1'];
    if (handler === undefined) throw new Error('no handler');
    await expect(
      handler.process(
        envelope({ plan: 'gold', status: 'active', cancelAtPeriodEnd: false, version: 1 }),
        context,
      ),
    ).rejects.toThrow(PermanentEventError);
  });
});
