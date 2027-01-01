import { describe, expect, it } from 'vitest';
import { activityDetail, activityKey } from '../src/lib/activity.ts';
import type { AuditRecord } from '../src/lib/tenant-schemas.ts';

function record(type: string, payload: Record<string, unknown>, subject?: string): AuditRecord {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type,
    ...(subject === undefined ? {} : { subject }),
    occurredAt: '2026-12-15T10:00:00.000Z',
    payload,
  };
}

const ROLE = '0c0c0c0c-0000-4000-8000-00000000000c';
const READERS = { name: 'readers', permissions: ['access.roles.read'] };

describe('the message key of an event type', () => {
  it.each([
    ['access.role.changed.v1', 'access-role-changed'],
    ['tenancy.member.added.v1', 'tenancy-member-added'],
    ['entitlement.limit.reached.v12', 'entitlement-limit-reached'],
  ])('of %s is %s', (type, key) => {
    expect(activityKey(type)).toBe(key);
  });
});

describe('the detail of an activity', () => {
  it.each([
    [record('access.role.changed.v1', { roleId: ROLE }), ROLE],
    [
      record('access.role.changed.v2', { roleId: ROLE, change: 'created', after: READERS }),
      'readers',
    ],
    [
      record('access.role.changed.v2', {
        roleId: ROLE,
        change: 'updated',
        before: READERS,
        after: { name: 'readers', permissions: ['access.roles.manage'] },
      }),
      'readers',
    ],
    [
      record('access.role.changed.v2', {
        roleId: ROLE,
        change: 'updated',
        before: READERS,
        after: { ...READERS, name: 'viewers' },
      }),
      'readers → viewers',
    ],
    [
      record('access.role.changed.v2', { roleId: ROLE, change: 'deleted', before: READERS }),
      'readers',
    ],
    [record('access.role.changed.v2', { roleId: ROLE, after: { name: 42 } }), ROLE],
    [
      record('entitlement.plan.changed.v1', { plan: 'standard', previousPlan: 'free' }),
      'free → standard',
    ],
    [record('entitlement.plan.changed.v1', { plan: 'standard' }), 'standard'],
    [
      record('entitlement.limit.reached.v1', { meter: 'api-calls', limit: 1, used: 1 }),
      'api-calls',
    ],
    [record('tenancy.tenant.provisioned.v1', { placement: 'silo' }), 'silo'],
    [
      record('billing.subscription.changed.v1', { plan: 'team', status: 'active', version: 1 }),
      'team: active',
    ],
    [record('billing.subscription.changed.v1', { plan: null, status: 'ended' }), 'ended'],
    [
      record('tenancy.operator.acted.v1', { action: 'tenant.show' }, 'operator-service'),
      'tenant.show',
    ],
    [
      record('entitlement.operator.acted.v1', { action: 'plan.change' }, 'operator-service'),
      'plan.change',
    ],
    [record('tenancy.member.added.v1', { subject: 'user-a', version: 1 }, 'user-a'), 'user-a'],
    [record('example.thing.happened.v1', {}, 'user-b'), 'user-b'],
  ])('of %j is %s', (given, detail) => {
    expect(activityDetail(given, 'en')).toBe(detail);
  });

  it('names a role in the language, or in the default one', () => {
    const names = { en: 'Readers', de: 'Leser' };
    const change = record('access.role.changed.v2', {
      roleId: ROLE,
      change: 'updated',
      before: READERS,
      after: { ...READERS, names },
    });
    expect(activityDetail(change, 'de')).toBe('readers → Leser');
    expect(activityDetail(change, 'tr')).toBe('readers → Readers');
  });

  it.each([
    record('access.role.changed.v1', { roleId: 42 }),
    record('access.role.changed.v2', { before: null, after: 'readers' }),
    record('entitlement.plan.changed.v1', { previousPlan: 'free' }),
    record('entitlement.limit.reached.v1', { meter: '' }),
    record('billing.subscription.changed.v1', { plan: 'team' }),
    record('entitlement.operator.acted.v1', { action: 7 }, 'operator-service'),
    record('example.thing.happened.v1', {}),
  ])('is left out when the payload does not hold it: %j', (given) => {
    expect(activityDetail(given, 'en')).toBeUndefined();
  });
});
