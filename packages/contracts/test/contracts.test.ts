import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  LOCALES,
  ACCESS_EVENTS,
  ACCESS_EVENTS_V2,
  assignmentsChangedV2Payload,
  BILLING_EVENTS,
  decisionPath,
  decisionRequest,
  ENTITLEMENT_EVENTS,
  ENTITLEMENT_KEY,
  ENTITLEMENT_OPERATOR_ACTIONS,
  entitlementOperatorActionPayload,
  invitationAcceptedPayload,
  invitationCreatedPayload,
  invitationRevokedPayload,
  limitReachedPayload,
  planChangedPayload,
  isPermission,
  memberAddedPayload,
  membershipAppliedPayload,
  memberRemovedPayload,
  OPERATOR_SERVICE,
  PERMISSION_KEY,
  PERMISSION_KEYS,
  PERMISSIONS,
  roleChangedV2Payload,
  subscriptionChangedPayload,
  SYSTEM_ROLES,
  TENANCY_EVENTS,
  TENANCY_OPERATOR_ACTIONS,
  tenancyOperatorActionPayload,
  tenantProvisionedPayload,
} from '../src/index.ts';

describe('the invitation events (docs/adr/0035)', () => {
  const invitationId = 'e0000000-0000-4000-8000-000000000001';
  const expiresAt = '2027-01-03T10:00:00.000Z';
  const email = 'bob@example.test';

  it('carry the invitation and the users involved', () => {
    expect(
      invitationCreatedPayload.safeParse({ invitationId, invitedBy: 'user-a', expiresAt }).success,
    ).toBe(true);
    expect(invitationAcceptedPayload.safeParse({ invitationId, subject: 'user-b' }).success).toBe(
      true,
    );
    for (const reason of ['withdrawn', 'not-sent']) {
      expect(
        invitationRevokedPayload.safeParse({ invitationId, revokedBy: 'user-a', reason }).success,
      ).toBe(true);
    }
  });

  it('carry the role an invitation offers, by key or id', () => {
    const created = { invitationId, invitedBy: 'user-a', expiresAt };
    const offers = (role: unknown): boolean =>
      invitationCreatedPayload.safeParse({ ...created, role }).success;
    expect(offers({ kind: 'system', key: 'owner' })).toBe(true);
    expect(offers({ kind: 'tenant', roleId: invitationId })).toBe(true);
    expect(offers({ kind: 'system', key: 'readers' })).toBe(false);
    expect(offers('admin')).toBe(false);
  });

  it('carry no address, which append-only audit records could never erase', () => {
    expect(
      invitationCreatedPayload.safeParse({ invitationId, invitedBy: 'user-a', expiresAt, email })
        .success,
    ).toBe(false);
    expect(
      invitationAcceptedPayload.safeParse({ invitationId, subject: 'user-b', email }).success,
    ).toBe(false);
    expect(
      invitationRevokedPayload.safeParse({
        invitationId,
        revokedBy: 'user-a',
        reason: 'withdrawn',
        email,
      }).success,
    ).toBe(false);
    expect(
      invitationRevokedPayload.safeParse({ invitationId, revokedBy: 'user-a', reason: 'expired' })
        .success,
    ).toBe(false);
  });
});

describe('the role event v2 (docs/adr/0036)', () => {
  const roleId = '0c0c0c0c-0000-4000-8000-00000000000c';
  const readers = { name: 'readers', permissions: ['access.roles.read'] };
  const managers = { name: 'managers', permissions: ['access.roles.manage', 'access.roles.read'] };

  const manyPermissions = (count: number) =>
    Array.from({ length: count }, (_, i) => `demo.r${String(i)}.read`);

  it('is version 2 of the role event that version 1 names', () => {
    expect(ACCESS_EVENTS_V2.roleChanged).toBe(ACCESS_EVENTS.roleChanged.replace(/\.v1$/, '.v2'));
  });

  it('stays out of the catalog that the decision caches bind, which holds version 1 only', () => {
    expect(Object.values(ACCESS_EVENTS).filter((type) => !type.endsWith('.v1'))).toEqual([]);
  });

  it('accepts a role with the longest name and the most permissions', () => {
    const largest = { name: 'x'.repeat(63), permissions: manyPermissions(200) };
    expect(
      roleChangedV2Payload.safeParse({ roleId, change: 'created', after: largest }).success,
    ).toBe(true);
  });

  it('says what a created, changed or deleted role was before and is after', () => {
    for (const payload of [
      { roleId, change: 'created', after: readers },
      { roleId, change: 'updated', before: readers, after: managers },
      { roleId, change: 'deleted', before: managers },
      {
        roleId,
        change: 'updated',
        before: readers,
        after: { ...readers, names: { en: 'Readers', de: 'Leser', tr: 'Okurlar' } },
      },
    ]) {
      expect(roleChangedV2Payload.parse(payload)).toEqual(payload);
    }
  });

  it('says who changed the role, and who gave or took one (docs/adr/0061)', () => {
    const changed = { roleId, change: 'deleted', before: readers, changedBy: 'user-a' };
    expect(roleChangedV2Payload.parse(changed)).toEqual(changed);
    expect(roleChangedV2Payload.safeParse({ ...changed, changedBy: 'two words' }).success).toBe(
      false,
    );
    const given = {
      change: 'given',
      subject: 'user-b',
      role: { roleId, key: 'readers', names: { en: 'Readers', de: 'Leser', tr: 'Okurlar' } },
      resource: { type: 'item', id: '7' },
      changedBy: 'user-a',
    };
    expect(assignmentsChangedV2Payload.parse(given)).toEqual(given);
    for (const invalid of [
      { ...given, change: 'changed' },
      { ...given, changedBy: undefined },
      { ...given, role: { roleId } },
      { ...given, email: 'bob@example.test' },
    ]) {
      expect(assignmentsChangedV2Payload.safeParse(invalid).success).toBe(false);
    }
    const removed = { subject: 'user-b', version: 2, removedBy: 'user-a' };
    expect(memberRemovedPayload.parse(removed)).toEqual(removed);
  });

  it('refuses a state the change does not have, or a state that is no role', () => {
    for (const invalid of [
      { roleId, change: 'created', before: readers, after: readers },
      { roleId, change: 'updated', after: readers },
      { roleId, change: 'deleted', before: readers, after: readers },
      { roleId, change: 'renamed', before: readers, after: managers },
      { roleId, change: 'created', after: { name: 'Readers', permissions: ['access.roles.read'] } },
      { roleId, change: 'created', after: { name: 'readers', permissions: [] } },
      { roleId, change: 'created', after: { name: 'readers', permissions: ['read'] } },
      { roleId: 'not-a-uuid', change: 'created', after: readers },
      { roleId, change: 'created', after: { ...readers, name: 'x'.repeat(64) } },
      { roleId, change: 'created', after: { ...readers, permissions: manyPermissions(201) } },
    ]) {
      expect(roleChangedV2Payload.safeParse(invalid).success).toBe(false);
    }
  });

  it('carries a role’s name and permissions only, never who holds it', () => {
    expect(
      roleChangedV2Payload.safeParse({
        roleId,
        change: 'created',
        after: { ...readers, holders: ['user-a'] },
      }).success,
    ).toBe(false);
    expect(
      roleChangedV2Payload.safeParse({
        roleId,
        change: 'deleted',
        before: readers,
        actor: 'user-a',
      }).success,
    ).toBe(false);
  });
});

describe('permission catalog', () => {
  it('names every permission <service>.<resource>.<action> and describes it', () => {
    expect(PERMISSION_KEYS.length).toBeGreaterThan(0);
    for (const key of PERMISSION_KEYS) {
      expect(key).toMatch(PERMISSION_KEY);
      expect(PERMISSIONS[key].length).toBeGreaterThan(0);
    }
  });

  it('knows only catalog keys', () => {
    expect(isPermission('access.roles.read')).toBe(true);
    expect(isPermission('access.roles.delete-everything')).toBe(false);
    expect(isPermission('toString')).toBe(false);
  });

  it('gives the owner every permission of the catalog', () => {
    expect(Object.keys(SYSTEM_ROLES.owner.names)).toEqual([...LOCALES]);
    expect(LOCALES[0]).toBe(DEFAULT_LOCALE);
    expect([...SYSTEM_ROLES.owner.permissions].sort()).toEqual([...PERMISSION_KEYS].sort());
  });
});

describe('decision API v1', () => {
  it('accepts a permission with or without a resource, and nothing else', () => {
    expect(decisionRequest.safeParse({ permission: 'access.roles.read' }).success).toBe(true);
    expect(
      decisionRequest.safeParse({
        permission: 'access.roles.read',
        resource: { type: 'note', id: '6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e06' },
      }).success,
    ).toBe(true);
    for (const invalid of [
      {},
      { permission: 'notes.read' },
      { permission: 'access.roles.read', subject: 'someone-else' },
      { permission: 'access.roles.read', resource: { type: 'Note', id: 'x' } },
      { permission: 'access.roles.read', resource: { type: 'note', id: 'a b' } },
    ]) {
      expect(decisionRequest.safeParse(invalid).success).toBe(false);
    }
  });

  it('builds the versioned decision path', () => {
    expect(decisionPath('6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e06')).toBe(
      '/v1/tenants/6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e06/decisions',
    );
  });
});

describe('tenancy events v1', () => {
  it('names every event <service>.<entity>.<fact>.v1 of the tenancy service', () => {
    for (const type of Object.values(TENANCY_EVENTS)) {
      expect(type).toMatch(/^tenancy\.[a-z]+\.[a-z]+\.v1$/);
    }
  });

  it('accepts a member with or without a system role, and only system roles', () => {
    const added = (payload: object) => memberAddedPayload.safeParse(payload).success;
    expect(added({ subject: 'user-a', version: 1, systemRole: 'owner' })).toBe(true);
    expect(added({ subject: 'user-a', version: 1 })).toBe(true);
    expect(added({ subject: 'user-a', version: 1, systemRole: 'admin' })).toBe(false);
    expect(added({ subject: 'user a', version: 1 })).toBe(false);
    expect(memberRemovedPayload.safeParse({ subject: 'user-a', version: 2 }).success).toBe(true);
    expect(
      memberRemovedPayload.safeParse({ subject: 'user-a', version: 2, extra: 1 }).success,
    ).toBe(false);
  });

  it('takes the role of an invitation together with who offered it', () => {
    const added = (grant: object) =>
      memberAddedPayload.safeParse({ subject: 'user-b', version: 1, grant }).success;
    const roleId = '6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e06';
    expect(added({ role: { kind: 'system', key: 'owner' }, grantedBy: 'user-a' })).toBe(true);
    expect(added({ role: { kind: 'tenant', roleId }, grantedBy: 'user-a' })).toBe(true);
    expect(added({ role: { kind: 'tenant', roleId } })).toBe(false);
    expect(added({ grantedBy: 'user-a' })).toBe(false);
    expect(added({ role: { kind: 'system', key: 'admin' }, grantedBy: 'user-a' })).toBe(false);
    expect(added({ role: { kind: 'tenant', roleId: 'writer' }, grantedBy: 'user-a' })).toBe(false);
  });

  it('orders membership changes by a positive whole version, which every membership event needs', () => {
    for (const version of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) {
      expect(memberAddedPayload.safeParse({ subject: 'user-a', version }).success).toBe(false);
      expect(memberRemovedPayload.safeParse({ subject: 'user-a', version }).success).toBe(false);
    }
    expect(memberAddedPayload.safeParse({ subject: 'user-a' }).success).toBe(false);
    expect(memberRemovedPayload.safeParse({ subject: 'user-a' }).success).toBe(false);
  });

  it('accepts the two placements only', () => {
    expect(tenantProvisionedPayload.safeParse({ placement: 'silo' }).success).toBe(true);
    expect(tenantProvisionedPayload.safeParse({ placement: 'cloud' }).success).toBe(false);
  });

  it('names how a tenant came to be, and still reads an event from before it was named', () => {
    for (const origin of ['operator', 'self-service']) {
      expect(tenantProvisionedPayload.safeParse({ placement: 'pool', origin }).success).toBe(true);
    }
    expect(tenantProvisionedPayload.safeParse({ placement: 'pool' }).success).toBe(true);
    expect(
      tenantProvisionedPayload.safeParse({ placement: 'pool', origin: 'signup' }).success,
    ).toBe(false);
  });

  it('answers a membership with the id of the tenancy event', () => {
    expect(
      membershipAppliedPayload.safeParse({
        subject: 'user-a',
        requestId: '6f1d2c3b-4a59-4e8d-9c7b-1a2b3c4d5e06',
      }).success,
    ).toBe(true);
    expect(membershipAppliedPayload.safeParse({ subject: 'user-a', requestId: 'x' }).success).toBe(
      false,
    );
  });
});

describe('entitlement events v1', () => {
  it('names its events by the entitlement service, a fact and the version', () => {
    for (const type of Object.values(ENTITLEMENT_EVENTS)) {
      expect(type).toMatch(/^entitlement\.[a-z-]+\.[a-z-]+\.v1$/);
    }
  });

  it('carries plan keys of the catalog form only', () => {
    expect(planChangedPayload.safeParse({ plan: 'standard', previousPlan: 'free' }).success).toBe(
      true,
    );
    for (const plan of ['', 'Standard', 'free plan', '-free', 'a'.repeat(64)]) {
      expect(planChangedPayload.safeParse({ plan, previousPlan: 'free' }).success).toBe(false);
    }
    expect(ENTITLEMENT_KEY.test('api-calls')).toBe(true);
  });

  it('reports a reached limit with whole numbers, and a period only as a date', () => {
    const counter = { meter: 'api-calls', limit: 1000, used: 1000, periodStart: '2026-12-01' };
    expect(limitReachedPayload.safeParse(counter).success).toBe(true);
    expect(limitReachedPayload.safeParse({ meter: 'members', limit: 3, used: 3 }).success).toBe(
      true,
    );
    for (const change of [
      { limit: -1 },
      { used: 1.5 },
      { periodStart: '2026-12-01T00:00:00Z' },
      { extra: true },
    ]) {
      expect(limitReachedPayload.safeParse({ ...counter, ...change }).success).toBe(false);
    }
  });
});

describe('operator action events (docs/adr/0038)', () => {
  it.each([
    ['tenancy', tenancyOperatorActionPayload, TENANCY_OPERATOR_ACTIONS],
    ['entitlement', entitlementOperatorActionPayload, ENTITLEMENT_OPERATOR_ACTIONS],
  ] as const)(
    'records which %s action the operator client took, and nothing else',
    (_service, schema, actions) => {
      for (const action of actions) {
        expect(schema.safeParse({ action, operator: 'operator-service' }).success).toBe(true);
      }
      for (const payload of [
        { action: 'tenants.delete', operator: 'operator-service' },
        { action: actions[0], operator: '' },
        { action: actions[0] },
        { action: actions[0], operator: 'operator-service', reason: 'more' },
      ]) {
        expect(schema.safeParse(payload).success).toBe(false);
      }
    },
  );

  it('keeps the actions of one service apart from the other', () => {
    expect(
      tenancyOperatorActionPayload.safeParse({
        action: 'plan.change',
        operator: 'operator-service',
      }).success,
    ).toBe(false);
    expect(
      entitlementOperatorActionPayload.safeParse({
        action: 'tenants.list',
        operator: 'operator-service',
      }).success,
    ).toBe(false);
  });

  it('names the operator as the calling service of client operator-service', () => {
    expect(`${OPERATOR_SERVICE}-service`).toBe('operator-service');
  });
});

describe('who acted (docs/adr/0066)', () => {
  const plan = { plan: 'team', previousPlan: 'free' };
  const subscription = { plan: 'team', status: 'active', cancelAtPeriodEnd: false, version: 1 };
  const accepts = (actor: unknown): boolean[] => [
    planChangedPayload.safeParse({ ...plan, actor }).success,
    subscriptionChangedPayload.safeParse({ ...subscription, actor }).success,
  ];

  it.each([
    { kind: 'user', subject: 'user-a' },
    { kind: 'operator', operator: 'operator-service' },
    { kind: 'system' },
  ])('may be %j in a plan and a subscription event', (actor) => {
    expect(accepts(actor)).toEqual([true, true]);
  });

  it.each([
    null,
    {},
    { kind: 'user' },
    { kind: 'user', subject: '' },
    { kind: 'user', subject: 'user-a', name: 'Alice Example' },
    { kind: 'system', subject: 'user-a' },
    { kind: 'provider' },
  ])('is never %j', (actor) => {
    expect(accepts(actor)).toEqual([false, false]);
  });
});

describe('billing events v1 (docs/adr/0037)', () => {
  const changed = { plan: 'team', status: 'active', cancelAtPeriodEnd: false, version: 1 };

  it('names its events by the billing service, a fact and the version', () => {
    for (const type of Object.values(BILLING_EVENTS)) {
      expect(type).toMatch(/^billing\.[a-z-]+\.[a-z-]+\.v1$/);
    }
  });

  it('carries a plan key, or null for the default plan, with a normalized status', () => {
    expect(subscriptionChangedPayload.safeParse(changed).success).toBe(true);
    expect(
      subscriptionChangedPayload.safeParse({ ...changed, plan: null, status: 'ended' }).success,
    ).toBe(true);
    for (const change of [
      { plan: 'Team' },
      { status: 'trialing' },
      { status: 'canceled' },
      { version: 0 },
      { version: 1.5 },
      { cancelAtPeriodEnd: 'yes' },
      { customer: 'cus_example' },
    ]) {
      expect(subscriptionChangedPayload.safeParse({ ...changed, ...change }).success).toBe(false);
    }
  });
});
