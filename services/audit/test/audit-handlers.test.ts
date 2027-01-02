import {
  ACCESS_EVENTS,
  ACCESS_EVENTS_V2,
  BILLING_EVENTS,
  ENTITLEMENT_EVENTS,
  TENANCY_EVENTS,
} from '@workspace/contracts';
import { createLogger } from '@workspace/logger';
import { PermanentEventError, type HandlerContext } from '@workspace/messaging';
import { beforeEach, describe, expect, it } from 'vitest';
import { auditUseCases } from '../src/application/audit.ts';
import { auditHandlers } from '../src/presentation/messaging/audit-handlers.ts';
import { inMemoryAuditRecords } from './support/in-memory-audit-records.ts';

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const ROLE = '0c0c0c0c-0000-4000-8000-00000000000c';
const REQUEST = '0d0d0d0d-0000-4000-8000-00000000000d';
const READERS = { name: 'readers', permissions: ['access.roles.read'] };
const MANAGERS = { name: 'managers', permissions: ['access.roles.manage', 'access.roles.read'] };
const store = inMemoryAuditRecords(() => new Date('2026-12-15T10:00:00.000Z'));
const clients: unknown[] = [];
const handlers = auditHandlers(auditUseCases({ reader: store.reader }), (client, tenantId) => {
  clients.push(client);
  return store.appender(tenantId);
});
// The handlers pass the client through to the appender only; the in-memory one never touches it.
const transaction = Object.create(null) as HandlerContext['client'];
const context: HandlerContext = {
  client: transaction,
  logger: createLogger({ name: 'audit-handlers-test', level: 'silent' }),
};

let ids = 0;
function deliver(type: string, payload: unknown): Promise<void> {
  const handler = handlers[type];
  if (handler === undefined) throw new Error(`no handler for ${type}`);
  ids += 1;
  return handler.process(
    {
      id: `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`,
      type,
      tenantId: TENANT,
      correlationId: 'req-audit-1',
      occurredAt: '2026-12-15T09:59:59.000+00:00',
      payload,
    },
    context,
  );
}

beforeEach(() => {
  store.reset();
  clients.length = 0;
});

describe('the audited events', () => {
  it('are every event of the foundation’s services, of every version', () => {
    const { memberConfirmed, ...changes } = TENANCY_EVENTS;
    // Said once by a migration about members of before: nobody did anything (docs/adr/0057).
    expect(Object.keys(handlers)).not.toContain(memberConfirmed);
    expect(Object.keys(handlers).sort()).toEqual(
      [
        ...Object.values(changes),
        ...Object.values(ACCESS_EVENTS),
        ...Object.values(ACCESS_EVENTS_V2),
        ...Object.values(ENTITLEMENT_EVENTS),
        ...Object.values(BILLING_EVENTS),
      ].sort(),
    );
  });

  it.each([
    [TENANCY_EVENTS.memberAdded, { subject: 'user-a', version: 1, systemRole: 'owner' }, 'user-a'],
    [TENANCY_EVENTS.memberRemoved, { subject: 'user-a', version: 2 }, 'user-a'],
    [TENANCY_EVENTS.tenantProvisioned, { placement: 'pool' }, undefined],
    [TENANCY_EVENTS.tenantProvisioned, { placement: 'pool', origin: 'self-service' }, undefined],
    [
      TENANCY_EVENTS.invitationCreated,
      { invitationId: REQUEST, invitedBy: 'user-a', expiresAt: '2027-01-04T10:00:00.000Z' },
      'user-a',
    ],
    [TENANCY_EVENTS.invitationAccepted, { invitationId: REQUEST, subject: 'user-d' }, 'user-d'],
    [
      TENANCY_EVENTS.invitationRevoked,
      { invitationId: REQUEST, revokedBy: 'user-a', reason: 'withdrawn' },
      'user-a',
    ],
    [ACCESS_EVENTS.assignmentsChanged, { subject: 'user-b' }, 'user-b'],
    [
      TENANCY_EVENTS.memberRemoved,
      { subject: 'user-a', version: 2, removedBy: 'user-b' },
      'user-a',
    ],
    [
      ACCESS_EVENTS_V2.assignmentsChanged,
      {
        change: 'given',
        subject: 'user-b',
        role: { roleId: ROLE, key: 'readers', names: { en: 'Readers' } },
        changedBy: 'user-a',
      },
      'user-b',
    ],
    [ACCESS_EVENTS_V2.roleChanged, { roleId: ROLE, change: 'created', after: READERS }, undefined],
    [
      ACCESS_EVENTS_V2.roleChanged,
      { roleId: ROLE, change: 'created', after: READERS, changedBy: 'user-a' },
      undefined,
    ],
    [
      ACCESS_EVENTS_V2.roleChanged,
      { roleId: ROLE, change: 'updated', before: READERS, after: MANAGERS },
      undefined,
    ],
    [
      ACCESS_EVENTS_V2.roleChanged,
      { roleId: ROLE, change: 'deleted', before: MANAGERS },
      undefined,
    ],
    [ACCESS_EVENTS.membershipApplied, { subject: 'user-c', requestId: REQUEST }, 'user-c'],
    [ENTITLEMENT_EVENTS.planChanged, { plan: 'standard', previousPlan: 'free' }, undefined],
    [
      ENTITLEMENT_EVENTS.planChanged,
      {
        plan: 'standard',
        previousPlan: 'free',
        actor: { kind: 'operator', operator: 'operator-service' },
      },
      'operator-service',
    ],
    [
      BILLING_EVENTS.subscriptionChanged,
      {
        plan: 'team',
        status: 'active',
        cancelAtPeriodEnd: true,
        version: 2,
        actor: { kind: 'user', subject: 'user-a' },
      },
      'user-a',
    ],
    [
      BILLING_EVENTS.subscriptionChanged,
      {
        plan: 'team',
        status: 'past-due',
        cancelAtPeriodEnd: false,
        version: 3,
        actor: { kind: 'system' },
      },
      undefined,
    ],
    [
      TENANCY_EVENTS.invitationCreated,
      {
        invitationId: REQUEST,
        invitedBy: 'user-a',
        expiresAt: '2026-12-22T10:00:00.000Z',
        role: { kind: 'tenant', roleId: '0c0c0c0c-0000-4000-8000-00000000000c' },
      },
      'user-a',
    ],
    [
      ENTITLEMENT_EVENTS.limitReached,
      { meter: 'api-calls', limit: 1000, used: 1000, periodStart: '2026-12-01' },
      undefined,
    ],
    [
      BILLING_EVENTS.subscriptionChanged,
      { plan: 'team', status: 'active', cancelAtPeriodEnd: false, version: 1 },
      undefined,
    ],
    [
      TENANCY_EVENTS.operatorActed,
      { action: 'tenants.list', operator: 'operator-service' },
      'operator-service',
    ],
    [
      ENTITLEMENT_EVENTS.operatorActed,
      { action: 'plan.change', operator: 'operator-service' },
      'operator-service',
    ],
  ])('records %s with its payload and subject', async (type, payload, subject) => {
    await deliver(type, payload);
    expect(store.records.get(TENANT)).toEqual([
      {
        id: expect.any(String) as unknown,
        type,
        subject,
        correlationId: 'req-audit-1',
        occurredAt: new Date('2026-12-15T09:59:59.000Z'),
        recordedAt: new Date('2026-12-15T10:00:00.000Z'),
        payload,
      },
    ]);
    // In the consumer's transaction, with the event's inbox row.
    expect(clients).toHaveLength(1);
    expect(clients[0]).toBe(transaction);
  });

  it.each([
    [ACCESS_EVENTS.roleChanged, { roleId: 'not-a-uuid' }],
    [ACCESS_EVENTS.roleChanged, { roleId: ROLE, extra: true }],
    [ACCESS_EVENTS_V2.roleChanged, { roleId: ROLE, change: 'updated', after: READERS }],
    [ACCESS_EVENTS_V2.roleChanged, { roleId: ROLE, change: 'created', after: READERS, actor: 'x' }],
    [ACCESS_EVENTS_V2.assignmentsChanged, { change: 'given', subject: 'user-b' }],
    [TENANCY_EVENTS.memberAdded, { subject: 'user-a' }],
    [ENTITLEMENT_EVENTS.planChanged, 'standard'],
    [BILLING_EVENTS.subscriptionChanged, { plan: 'team', status: 'paused', version: 1 }],
    [TENANCY_EVENTS.operatorActed, { action: 'plan.change', operator: 'operator-service' }],
    [ENTITLEMENT_EVENTS.operatorActed, { action: 'plan.show' }],
  ])('refuses %s with a payload outside its contract, permanently', async (type, payload) => {
    await expect(deliver(type, payload)).rejects.toBeInstanceOf(PermanentEventError);
    expect(store.records.get(TENANT) ?? []).toEqual([]);
    // Refused before any record was appended, not appended and rolled back.
    expect(clients).toHaveLength(0);
  });

  it('acknowledges a role change of version 1 without recording it: version 2 records it', async () => {
    await deliver(ACCESS_EVENTS.roleChanged, { roleId: ROLE });
    expect(store.records.get(TENANT) ?? []).toEqual([]);
    expect(clients).toHaveLength(0);
  });

  it('refuses an event whose id another event has taken, permanently, and keeps the first', async () => {
    const id = '0d0d0d0d-0000-4000-8000-00000000000d';
    const deliverAs = (type: string, payload: unknown) =>
      handlers[type]?.process(
        {
          id,
          type,
          tenantId: TENANT,
          correlationId: 'req-audit-1',
          occurredAt: '2026-12-15T09:59:59.000Z',
          payload,
        },
        context,
      );
    await deliverAs(ACCESS_EVENTS.membershipApplied, { subject: 'user-c', requestId: REQUEST });
    await expect(
      deliverAs(ENTITLEMENT_EVENTS.planChanged, { plan: 'standard', previousPlan: 'free' }),
    ).rejects.toBeInstanceOf(PermanentEventError);
    expect(store.records.get(TENANT)?.map(({ type }) => type)).toEqual([
      ACCESS_EVENTS.membershipApplied,
    ]);
  });

  it('records an event id in lowercase, as the database returns it', async () => {
    await handlers[ACCESS_EVENTS.assignmentsChanged]?.process(
      {
        id: '0E0E0E0E-0000-4000-8000-00000000000E',
        type: ACCESS_EVENTS.assignmentsChanged,
        tenantId: TENANT,
        correlationId: 'req-audit-3',
        occurredAt: '2026-12-15T09:59:59.000Z',
        payload: { subject: 'user-b' },
      },
      context,
    );
    expect(store.records.get(TENANT)?.[0]?.id).toBe('0e0e0e0e-0000-4000-8000-00000000000e');
  });

  it('records the time of an event to the millisecond, as the database demands', async () => {
    await handlers[ACCESS_EVENTS.assignmentsChanged]?.process(
      {
        id: '0e0e0e0e-0000-4000-8000-00000000000f',
        type: ACCESS_EVENTS.assignmentsChanged,
        tenantId: TENANT,
        correlationId: 'req-audit-4',
        occurredAt: '2026-12-15T09:59:59.123456Z',
        payload: { subject: 'user-b' },
      },
      context,
    );
    expect(store.records.get(TENANT)?.[0]?.occurredAt).toEqual(
      new Date('2026-12-15T09:59:59.123Z'),
    );
  });

  it('records a redelivered event once', async () => {
    const handler = handlers[ACCESS_EVENTS.assignmentsChanged];
    const event = {
      id: '0e0e0e0e-0000-4000-8000-00000000000e',
      type: ACCESS_EVENTS.assignmentsChanged,
      tenantId: TENANT,
      correlationId: 'req-audit-2',
      occurredAt: '2026-12-15T09:59:59.000Z',
      payload: { subject: 'user-b' },
    };
    await handler?.process(event, context);
    await handler?.process(event, context);
    expect(store.records.get(TENANT)).toHaveLength(1);
  });
});
