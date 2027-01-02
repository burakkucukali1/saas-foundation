import { describe, expect, it } from 'vitest';
import {
  entitlementUseCases,
  LimitExceededError,
  NotTheRecorderError,
  MeterNotRecordableError,
  UnknownFeatureError,
  UnknownMeterError,
  UnknownPlanError,
} from '../src/application/entitlements.ts';
import { membershipUseCases } from '../src/application/memberships.ts';
import { inMemoryEntitlements } from './support/in-memory-entitlement-store.ts';

// Fictional tenants and users.
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
/** The service that measures `api-calls` (the catalog's example). */
const GATEWAY = 'gateway';
const COMMAND_LINE = { kind: 'operator', operator: 'entitlement-cli' };
const NOW = new Date('2026-12-15T10:00:00.000Z');

function setup(now: () => Date = () => NOW) {
  const memory = inMemoryEntitlements();
  const entitlements = entitlementUseCases({ store: memory.store, clock: now });
  const memberships = membershipUseCases({ clock: now });
  return { memory, entitlements, memberships };
}

describe('entitlements of a tenant', () => {
  it('puts a tenant the service has not heard of on the default plan with nothing used', async () => {
    const { entitlements } = setup();
    expect(await entitlements.getEntitlements(TENANT)).toMatchObject({
      plan: { key: 'free' },
      features: [],
      meters: [
        { meter: 'members', kind: 'gauge', limit: 3, used: 0 },
        { meter: 'api-calls', kind: 'monthly', limit: 1000, used: 0, periodStart: '2026-12-01' },
      ],
    });
    expect((await entitlements.getEntitlements(TENANT)).meters[0]).not.toHaveProperty(
      'periodStart',
    );
  });

  it('answers features from the plan, and refuses features the catalog lacks', async () => {
    const { entitlements } = setup();
    expect(await entitlements.isFeatureEnabled(TENANT, 'custom-roles')).toBe(false);
    await entitlements.assignPlan(TENANT, 'standard', 'op-1');
    expect(await entitlements.isFeatureEnabled(TENANT, 'custom-roles')).toBe(true);
    await expect(entitlements.isFeatureEnabled(TENANT, 'teleport')).rejects.toThrow(
      UnknownFeatureError,
    );
  });
});

describe('recording usage', () => {
  it('counts up to the limit, publishes limit.reached once, then refuses', async () => {
    const { entitlements, memory } = setup();
    expect(
      await entitlements.recordUsage(TENANT, 'api-calls', 999, GATEWAY, 'req-1'),
    ).toMatchObject({
      used: 999,
      limit: 1000,
    });
    expect(memory.events).toEqual([]);
    expect(await entitlements.recordUsage(TENANT, 'api-calls', 1, GATEWAY, 'req-2')).toMatchObject({
      used: 1000,
    });
    expect(memory.events).toEqual([
      {
        tenantId: TENANT,
        event: {
          type: 'entitlement.limit.reached.v1',
          payload: { meter: 'api-calls', limit: 1000, used: 1000, periodStart: '2026-12-01' },
          correlationId: 'req-2',
          occurredAt: NOW,
        },
      },
    ]);
    const refused = entitlements.recordUsage(TENANT, 'api-calls', 1, GATEWAY, 'req-3');
    await expect(refused).rejects.toThrow(LimitExceededError);
    await expect(refused).rejects.toMatchObject({ meter: 'api-calls', limit: 1000, used: 1000 });
    expect(memory.events).toHaveLength(1);
    expect((await entitlements.getEntitlements(TENANT)).meters[1]?.used).toBe(1000);
  });

  it('refuses a service that does not measure the meter, and records nothing', async () => {
    const { entitlements, memory } = setup();
    await expect(
      entitlements.recordUsage(TENANT, 'api-calls', 1, 'billing', 'req-1'),
    ).rejects.toThrow(NotTheRecorderError);
    expect(memory.tenant(TENANT).counters.size).toBe(0);
    expect(memory.events).toEqual([]);
  });

  it('starts counting again in the next month', async () => {
    let now = new Date('2026-12-31T23:59:00.000Z');
    const { entitlements } = setup(() => now);
    await entitlements.recordUsage(TENANT, 'api-calls', 1000, GATEWAY, 'req-1');
    now = new Date('2027-01-01T00:00:00.000Z');
    expect(await entitlements.recordUsage(TENANT, 'api-calls', 5, GATEWAY, 'req-2')).toMatchObject({
      used: 5,
      periodStart: '2027-01-01',
    });
  });

  it('keeps tenants apart', async () => {
    const { entitlements } = setup();
    const other = '0b0b0b0b-0000-4000-8000-00000000000b';
    await entitlements.recordUsage(TENANT, 'api-calls', 1000, GATEWAY, 'req-1');
    expect(await entitlements.recordUsage(other, 'api-calls', 1, GATEWAY, 'req-2')).toMatchObject({
      used: 1,
    });
  });

  it('allows more on a larger plan, and anything on an unlimited one', async () => {
    const { entitlements } = setup();
    await entitlements.recordUsage(TENANT, 'api-calls', 1000, GATEWAY, 'req-1');
    await entitlements.assignPlan(TENANT, 'enterprise', 'op-1');
    expect(
      await entitlements.recordUsage(TENANT, 'api-calls', 1_000_000, GATEWAY, 'req-2'),
    ).toMatchObject({
      used: 1_001_000,
      limit: null,
    });
  });

  it('refuses unknown meters and gauges, which count by themselves', async () => {
    const { entitlements } = setup();
    await expect(entitlements.recordUsage(TENANT, 'storage', 1, GATEWAY, 'req-1')).rejects.toThrow(
      UnknownMeterError,
    );
    await expect(entitlements.recordUsage(TENANT, 'members', 1, GATEWAY, 'req-1')).rejects.toThrow(
      MeterNotRecordableError,
    );
  });
});

describe('assigning a plan', () => {
  it('changes the plan and publishes plan.changed with the plan before', async () => {
    const { entitlements, memory } = setup();
    expect(await entitlements.assignPlan(TENANT, 'standard', 'op-1')).toEqual({
      plan: 'standard',
      previousPlan: 'free',
      changed: true,
    });
    expect(memory.events.map(({ event }) => [event.type, event.payload])).toEqual([
      [
        'entitlement.plan.changed.v1',
        { plan: 'standard', previousPlan: 'free', actor: COMMAND_LINE },
      ],
    ]);
    expect((await entitlements.getEntitlements(TENANT)).plan.key).toBe('standard');
  });

  it('publishes nothing when the tenant is on that plan already', async () => {
    const { entitlements, memory } = setup();
    expect(await entitlements.assignPlan(TENANT, 'free', 'op-1')).toMatchObject({
      changed: false,
    });
    await entitlements.assignPlan(TENANT, 'standard', 'op-2');
    expect(await entitlements.assignPlan(TENANT, 'standard', 'op-3')).toMatchObject({
      changed: false,
    });
    expect(memory.events).toHaveLength(1);
  });

  it('treats a tenant on a removed plan as on the default plan', async () => {
    const { entitlements, memory } = setup();
    memory.tenant(TENANT).planKey = 'retired-plan';
    expect(await entitlements.assignPlan(TENANT, 'free', 'op-1')).toEqual({
      plan: 'free',
      previousPlan: 'free',
      changed: false,
    });
    expect(memory.tenant(TENANT).planKey).toBe('free');
    expect(memory.events).toEqual([]);
  });

  it('refuses a plan the catalog does not have, changing nothing', async () => {
    const { entitlements, memory } = setup();
    await entitlements.assignPlan(TENANT, 'standard', 'op-1');
    await expect(entitlements.assignPlan(TENANT, 'platinum', 'op-2')).rejects.toThrow(
      UnknownPlanError,
    );
    expect(memory.tenant(TENANT).planKey).toBe('standard');
    expect(memory.events).toHaveLength(1);
  });

  it('reports each limit a downgrade leaves reached, with plan.changed', async () => {
    const { entitlements, memberships, memory } = setup();
    await entitlements.assignPlan(TENANT, 'standard', 'op-1');
    const writer = memory.writerFor(TENANT);
    for (const subject of ['user-a', 'user-b', 'user-c', 'user-d', 'user-e']) {
      await memberships.memberAdded(writer, { subject, version: 1 }, `evt-${subject}`);
    }
    await entitlements.recordUsage(TENANT, 'api-calls', 400, GATEWAY, 'req-1');
    memory.events.length = 0;
    await entitlements.assignPlan(TENANT, 'free', 'op-2');
    // 5 members against a limit of 3; 400 api-calls stay below 1000.
    expect(
      memory.events.map(({ event }) => [event.type, event.payload, event.correlationId]),
    ).toEqual([
      [
        'entitlement.plan.changed.v1',
        { plan: 'free', previousPlan: 'standard', actor: COMMAND_LINE },
        'op-2',
      ],
      ['entitlement.limit.reached.v1', { meter: 'members', limit: 3, used: 5 }, 'op-2'],
    ]);
  });

  it('reports no limit a downgrade leaves reached that was reached before it', async () => {
    const { entitlements, memberships, memory } = setup();
    const writer = memory.writerFor(TENANT);
    for (const subject of ['user-a', 'user-b', 'user-c', 'user-d']) {
      await memberships.memberAdded(writer, { subject, version: 1 }, `evt-${subject}`);
    }
    // 4 members on free (limit 3): reached when the third came. Enterprise, then back.
    await entitlements.assignPlan(TENANT, 'standard', 'op-1');
    memory.tenant(TENANT).planKey = 'free';
    memory.events.length = 0;
    await entitlements.assignPlan(TENANT, 'free', 'op-2');
    expect(memory.events).toEqual([]);
    memory.tenant(TENANT).planKey = undefined;
    await entitlements.assignPlan(TENANT, 'standard', 'op-3');
    memory.events.length = 0;
    // From standard (25) the 4 members were below the old limit: reached by the downgrade.
    await entitlements.assignPlan(TENANT, 'free', 'op-4');
    expect(memory.events.map(({ event }) => event.type)).toEqual([
      'entitlement.plan.changed.v1',
      'entitlement.limit.reached.v1',
    ]);
    // A further change between plans the usage was over already reports nothing again.
    memory.tenant(TENANT).planKey = 'free';
    memory.events.length = 0;
    await entitlements.recordUsage(TENANT, 'api-calls', 1000, GATEWAY, 'req-1');
    memory.events.length = 0;
    await entitlements.assignPlan(TENANT, 'standard', 'op-5');
    await entitlements.assignPlan(TENANT, 'free', 'op-6');
    expect(memory.events.map(({ event }) => event.payload)).toEqual([
      { plan: 'standard', previousPlan: 'free', actor: COMMAND_LINE },
      { plan: 'free', previousPlan: 'standard', actor: COMMAND_LINE },
      { meter: 'members', limit: 3, used: 4 },
      { meter: 'api-calls', limit: 1000, used: 1000, periodStart: '2026-12-01' },
    ]);
  });

  it('reports a counter a downgrade leaves at its limit with its period, and nothing on an upgrade', async () => {
    const { entitlements, memory } = setup();
    await entitlements.assignPlan(TENANT, 'standard', 'op-1');
    await entitlements.recordUsage(TENANT, 'api-calls', 1000, GATEWAY, 'req-1');
    memory.events.length = 0;
    await entitlements.assignPlan(TENANT, 'free', 'op-2');
    expect(memory.events.at(-1)?.event.payload).toEqual({
      meter: 'api-calls',
      limit: 1000,
      used: 1000,
      periodStart: '2026-12-01',
    });
    memory.events.length = 0;
    await entitlements.assignPlan(TENANT, 'enterprise', 'op-3');
    expect(memory.events.map(({ event }) => event.type)).toEqual(['entitlement.plan.changed.v1']);
  });
});

describe('the members gauge', () => {
  it('counts members from membership events and publishes reaching the limit once', async () => {
    const { memory, memberships, entitlements } = setup();
    const writer = memory.writerFor(TENANT);
    for (const subject of ['user-a', 'user-b', 'user-c', 'user-d']) {
      await memberships.memberAdded(writer, { subject, version: 1 }, `evt-${subject}`);
    }
    expect((await entitlements.getEntitlements(TENANT)).meters[0]).toMatchObject({
      meter: 'members',
      used: 4,
      limit: 3,
    });
    expect(memory.events).toEqual([
      {
        tenantId: TENANT,
        event: {
          type: 'entitlement.limit.reached.v1',
          payload: { meter: 'members', limit: 3, used: 3 },
          correlationId: 'evt-user-c',
          occurredAt: NOW,
        },
      },
    ]);
    // Down below the limit and up to it again: reached again.
    await memberships.memberRemoved(writer, { subject: 'user-d', version: 2 }, 'evt-rm-d');
    await memberships.memberRemoved(writer, { subject: 'user-c', version: 2 }, 'evt-rm-c');
    await memberships.memberAdded(writer, { subject: 'user-c', version: 3 }, 'evt-again');
    expect(memory.events.map(({ event }) => event.correlationId)).toEqual([
      'evt-user-c',
      'evt-again',
    ]);
  });

  it('ignores stale and repeated events, so a late "added" never undoes a removal', async () => {
    const { memory, memberships } = setup();
    const writer = memory.writerFor(TENANT);
    await memberships.memberRemoved(writer, { subject: 'user-a', version: 2 }, 'evt-2');
    await memberships.memberAdded(writer, { subject: 'user-a', version: 1 }, 'evt-1');
    expect(memory.tenant(TENANT).members).toBe(0);
    await memberships.memberAdded(writer, { subject: 'user-b', version: 1 }, 'evt-3');
    await memberships.memberAdded(writer, { subject: 'user-b', version: 1 }, 'evt-3');
    expect(memory.tenant(TENANT).members).toBe(1);
  });

  it('publishes nothing for members added past a limit the tenant was over already', async () => {
    const { memory, memberships, entitlements } = setup();
    await entitlements.assignPlan(TENANT, 'enterprise', 'op-1');
    const writer = memory.writerFor(TENANT);
    for (const subject of ['user-a', 'user-b', 'user-c', 'user-d', 'user-e']) {
      await memberships.memberAdded(writer, { subject, version: 1 }, 'e');
    }
    await entitlements.assignPlan(TENANT, 'free', 'op-2');
    memory.events.length = 0;
    await memberships.memberAdded(writer, { subject: 'user-f', version: 1 }, 'e');
    expect(memory.tenant(TENANT).members).toBe(6);
    expect(memory.events).toEqual([]);
  });

  it('counts a redelivered removal once', async () => {
    const { memory, memberships } = setup();
    const writer = memory.writerFor(TENANT);
    await memberships.memberAdded(writer, { subject: 'user-a', version: 1 }, 'e1');
    await memberships.memberAdded(writer, { subject: 'user-b', version: 1 }, 'e2');
    await memberships.memberRemoved(writer, { subject: 'user-a', version: 2 }, 'e3');
    await memberships.memberRemoved(writer, { subject: 'user-a', version: 2 }, 'e3');
    expect(memory.tenant(TENANT).members).toBe(1);
  });

  it('publishes nothing for an unlimited plan', async () => {
    const { memory, memberships, entitlements } = setup();
    await entitlements.assignPlan(TENANT, 'enterprise', 'op-1');
    const writer = memory.writerFor(TENANT);
    for (let index = 0; index < 5; index += 1) {
      await memberships.memberAdded(writer, { subject: `user-${String(index)}`, version: 1 }, 'e');
    }
    expect(memory.events.map(({ event }) => event.type)).toEqual(['entitlement.plan.changed.v1']);
  });
});
