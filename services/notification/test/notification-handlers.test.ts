import { ENTITLEMENT_EVENTS, TENANCY_EVENTS } from '@workspace/contracts';
import { createLogger } from '@workspace/logger';
import { PermanentEventError, type HandlerContext } from '@workspace/messaging';
import { describe, expect, it } from 'vitest';
import { notificationUseCases } from '../src/application/notifications.ts';
import { notificationHandlers } from '../src/presentation/messaging/notification-handlers.ts';
import { inMemoryNotifications } from './support/in-memory-notifications.ts';

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const NOW = new Date('2026-12-19T10:00:00.000Z');

// The handlers pass the client through to the inbox only; the in-memory one never touches it.
const transaction = Object.create(null) as HandlerContext['client'];
const context: HandlerContext = {
  client: transaction,
  logger: createLogger({ name: 'notification-handlers-test', level: 'silent' }),
};

function setup(): ReturnType<typeof inMemoryNotifications> & {
  readonly deliver: (type: string, payload: unknown, id?: string) => Promise<void>;
  readonly useCases: ReturnType<typeof notificationUseCases>;
  readonly clients: unknown[];
} {
  const memory = inMemoryNotifications();
  const useCases = notificationUseCases({ store: memory.store, clock: () => NOW });
  const clients: unknown[] = [];
  const handlers = notificationHandlers(useCases, (client, tenantId) => {
    clients.push(client);
    return memory.inboxFor(client, tenantId);
  });
  let ids = 0;
  const deliver = (type: string, payload: unknown, id?: string): Promise<void> => {
    const handler = handlers[type];
    if (handler === undefined) throw new Error(`no handler for ${type}`);
    ids += 1;
    return handler.process(
      {
        id: id ?? `0F000000-0000-4000-8000-${String(ids).padStart(12, '0')}`,
        type,
        tenantId: TENANT,
        correlationId: 'req-notification-1',
        occurredAt: '2026-12-19T09:59:59.000+00:00',
        payload,
      },
      context,
    );
  };
  return { ...memory, deliver, useCases, clients };
}

describe('the handled events', () => {
  it('are the entitlement events about the tenant and the tenancy service’s membership events', () => {
    const handlers = notificationHandlers(
      notificationUseCases({ store: inMemoryNotifications().store, clock: () => NOW }),
      () => inMemoryNotifications().inboxFor(undefined, TENANT),
    );
    // An operator's action is for the audit trail only (docs/adr/0038): nobody is notified of it.
    expect(Object.keys(handlers).sort()).toEqual(
      [
        ENTITLEMENT_EVENTS.planChanged,
        ENTITLEMENT_EVENTS.limitReached,
        TENANCY_EVENTS.memberAdded,
        TENANCY_EVENTS.memberRemoved,
      ].sort(),
    );
  });

  it('turns a plan change into a notification of the event’s tenant, in its transaction', async () => {
    const { deliver, store, clients } = setup();
    await deliver(ENTITLEMENT_EVENTS.planChanged, { plan: 'standard', previousPlan: 'free' });
    expect(await store.recent(TENANT, 10)).toEqual([
      {
        // Lowercase, as PostgreSQL returns it.
        id: '0f000000-0000-4000-8000-000000000001',
        kind: 'plan-changed',
        params: { plan: 'standard', previousPlan: 'free' },
        occurredAt: new Date('2026-12-19T09:59:59.000Z'),
      },
    ]);
    expect(clients).toEqual([transaction]);
  });

  it('turns a reached limit into a notification with its meter and limit', async () => {
    const { deliver, store } = setup();
    await deliver(ENTITLEMENT_EVENTS.limitReached, {
      meter: 'api-calls',
      limit: 1000,
      used: 1000,
      periodStart: '2026-12-01',
    });
    expect(await store.recent(TENANT, 10)).toMatchObject([
      { kind: 'limit-reached', params: { meter: 'api-calls', limit: 1000 } },
    ]);
  });

  it('handles a redelivered event once', async () => {
    const { deliver, store } = setup();
    const id = '0f000000-0000-4000-8000-0000000000aa';
    await deliver(ENTITLEMENT_EVENTS.planChanged, { plan: 'standard', previousPlan: 'free' }, id);
    await deliver(ENTITLEMENT_EVENTS.planChanged, { plan: 'standard', previousPlan: 'free' }, id);
    expect(await store.recent(TENANT, 10)).toHaveLength(1);
  });

  it.each([
    [ENTITLEMENT_EVENTS.planChanged, { plan: 'standard' }],
    [ENTITLEMENT_EVENTS.planChanged, { plan: 'Standard!', previousPlan: 'free' }],
    [ENTITLEMENT_EVENTS.limitReached, { meter: 'members', limit: -1, used: 0 }],
    [TENANCY_EVENTS.memberRemoved, { subject: 'user-a' }],
    [TENANCY_EVENTS.memberAdded, { subject: 'user-a', version: 0 }],
  ])('refuses %s with a payload outside its contract, for good', async (type, payload) => {
    const { deliver, store } = setup();
    await expect(deliver(type, payload)).rejects.toThrow(PermanentEventError);
    expect(await store.recent(TENANT, 10)).toEqual([]);
  });

  it('ends the subscription of a member who left, by membership version', async () => {
    const { deliver, useCases, memberships } = setup();
    const alice = { subject: 'user-alice', email: 'alice@example.test' };
    const north = { locale: 'en', tenantName: 'North' } as const;
    await deliver(TENANCY_EVENTS.memberAdded, { subject: 'user-alice', version: 1 });
    await useCases.subscribe(TENANT, alice, north);
    await deliver(TENANCY_EVENTS.memberRemoved, { subject: 'user-alice', version: 2 });
    expect(await useCases.subscription(TENANT, alice)).toBeUndefined();
    expect(memberships.get(TENANT)?.get('user-alice')).toEqual({ version: 2, present: false });
    // A late member.added (version 1) does not make them a member again.
    await deliver(TENANCY_EVENTS.memberAdded, { subject: 'user-alice', version: 1 });
    await expect(useCases.subscribe(TENANT, alice, north)).rejects.toThrow('no longer a member');
    // A later one does.
    await deliver(TENANCY_EVENTS.memberAdded, { subject: 'user-alice', version: 3 });
    await useCases.subscribe(TENANT, alice, north);
    await deliver(TENANCY_EVENTS.memberRemoved, { subject: 'user-alice', version: 2 });
    expect(await useCases.subscription(TENANT, alice)).toBeDefined();
  });
});
