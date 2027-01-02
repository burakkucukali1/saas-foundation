import { describe, expect, it } from 'vitest';
import { activityOf, recentActivities } from '../src/lib/activity.ts';
import type { AuditRecord } from '../src/lib/tenant-schemas.ts';
import { named } from './support/roles.ts';

const ALICE = 'user-a';
const BOB = 'user-b';
const ROLE = '0c0c0c0c-0000-4000-8000-00000000000c';
const READERS = { name: 'readers-0c0c0c0c', names: named('Readers'), permissions: ['demo.read'] };

function record(
  type: string,
  payload: Record<string, unknown> = {},
  subject?: string,
): AuditRecord {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type,
    ...(subject === undefined ? {} : { subject }),
    occurredAt: '2026-12-15T10:00:00.000Z',
    payload,
  };
}

const roleChange = (payload: Record<string, unknown>): AuditRecord =>
  record('access.role.changed.v2', { roleId: ROLE, changedBy: ALICE, ...payload });

const PLANS = { plan: 'team', previousPlan: 'free' };
const BY_ALICE = { kind: 'user', subject: ALICE };
const subscription = (payload: Record<string, unknown>): AuditRecord =>
  record('billing.subscription.changed.v1', { status: 'active', ...payload });

describe('what a record says', () => {
  it.each([
    [
      roleChange({ change: 'created', after: READERS }),
      { sentence: 'role-created', actor: ALICE, values: { role: 'Readers' } },
    ],
    [
      roleChange({ change: 'updated', before: READERS, after: { ...READERS, permissions: [] } }),
      { sentence: 'role-changed', actor: ALICE, values: { role: 'Readers' } },
    ],
    [
      roleChange({
        change: 'updated',
        before: READERS,
        after: { ...READERS, names: named('Viewers') },
      }),
      { sentence: 'role-renamed', actor: ALICE, values: { before: 'Readers', role: 'Viewers' } },
    ],
    [
      roleChange({ change: 'deleted', before: READERS }),
      { sentence: 'role-deleted', actor: ALICE, values: { role: 'Readers' } },
    ],
    [
      record('access.assignments.changed.v2', {
        change: 'given',
        subject: BOB,
        role: { key: 'owner', names: named('Owner') },
        changedBy: ALICE,
      }),
      { sentence: 'role-given', actor: ALICE, member: BOB, values: { role: 'Owner' } },
    ],
    [
      record('access.assignments.changed.v2', {
        change: 'taken',
        subject: BOB,
        role: { roleId: ROLE, key: 'readers' },
        changedBy: ALICE,
      }),
      { sentence: 'role-taken', actor: ALICE, member: BOB, values: { role: 'readers' } },
    ],
    [record('tenancy.member.added.v1', {}, BOB), { sentence: 'member-added', member: BOB }],
    [
      record('tenancy.member.removed.v1', { removedBy: ALICE }, BOB),
      { sentence: 'member-removed', actor: ALICE, member: BOB },
    ],
    [record('tenancy.tenant.provisioned.v1'), { sentence: 'workspace-created' }],
    [
      record('tenancy.invitation.created.v1', { invitedBy: ALICE }),
      { sentence: 'invitation-created', actor: ALICE },
    ],
    [
      record('tenancy.invitation.revoked.v1', { revokedBy: ALICE, reason: 'withdrawn' }),
      { sentence: 'invitation-revoked', actor: ALICE },
    ],
    [
      record('tenancy.invitation.revoked.v1', { revokedBy: ALICE, reason: 'not-sent' }),
      { sentence: 'invitation-not-sent' },
    ],
    [
      record('entitlement.plan.changed.v1', { plan: 'team', previousPlan: 'free' }),
      { sentence: 'plan-changed', values: { before: 'free', plan: 'team' } },
    ],
    [
      record('tenancy.invitation.created.v1', {
        invitedBy: ALICE,
        role: { kind: 'tenant', roleId: '0c0c0c0c-0000-4000-8000-00000000000c' },
      }),
      {
        sentence: 'invitation-created',
        actor: ALICE,
        offered: { kind: 'tenant', roleId: '0c0c0c0c-0000-4000-8000-00000000000c' },
      },
    ],
    [
      record('entitlement.plan.changed.v1', { ...PLANS, actor: BY_ALICE }),
      {
        sentence: 'plan-changed-by',
        actor: ALICE,
        values: { before: 'free', plan: 'team' },
      },
    ],
    [
      record('entitlement.plan.changed.v1', {
        ...PLANS,
        actor: { kind: 'operator', operator: 'operator-service' },
      }),
      { sentence: 'plan-changed-support', values: { before: 'free', plan: 'team' } },
    ],
    [
      record('entitlement.plan.changed.v1', { ...PLANS, actor: { kind: 'system' } }),
      { sentence: 'plan-changed-system', values: { before: 'free', plan: 'team' } },
    ],
    [
      subscription({ cancelAtPeriodEnd: true, actor: BY_ALICE }),
      { sentence: 'subscription-cancelled-by', actor: ALICE },
    ],
    [
      subscription({ cancelAtPeriodEnd: false, actor: BY_ALICE }),
      { sentence: 'subscription-active-by', actor: ALICE },
    ],
    [subscription({ status: 'past-due', actor: BY_ALICE }), { sentence: 'subscription-past-due' }],
    [subscription({ actor: { kind: 'system' } }), { sentence: 'subscription-active-system' }],
    [
      subscription({ status: 'ended', actor: { kind: 'system' } }),
      { sentence: 'subscription-ended-system' },
    ],
    [
      record('entitlement.limit.reached.v1', { meter: 'members' }),
      { sentence: 'limit-reached', values: { meter: 'members' } },
    ],
    [
      record('billing.subscription.changed.v1', { status: 'active', cancelAtPeriodEnd: false }),
      { sentence: 'subscription-active' },
    ],
    [
      record('billing.subscription.changed.v1', { status: 'active', cancelAtPeriodEnd: true }),
      { sentence: 'subscription-cancelled' },
    ],
    [
      record('billing.subscription.changed.v1', { status: 'past-due', cancelAtPeriodEnd: true }),
      { sentence: 'subscription-past-due' },
    ],
    [
      record('billing.subscription.changed.v1', { status: 'ended', plan: null }),
      { sentence: 'subscription-ended' },
    ],
    [
      record('entitlement.operator.acted.v1', { action: 'plan.change' }),
      { sentence: 'operator-changed' },
    ],
    [
      record('tenancy.operator.acted.v1', { action: 'tenant.show' }),
      { sentence: 'operator-looked' },
    ],
    [record('example.thing.happened.v1', {}, BOB), { sentence: 'other' }],
  ])('of %j is %j', (given, activity) => {
    expect(activityOf(given, 'en')).toEqual(activity);
  });

  it("names a role in the reader's language, else in the default one, else by its key", () => {
    const created = (after: unknown): AuditRecord => roleChange({ change: 'created', after });
    const role = (given: AuditRecord, locale: string): string | undefined =>
      activityOf(given, locale)?.values?.['role'];
    const names = { en: 'Readers', de: 'Leser' };
    expect(role(created({ ...READERS, names }), 'de')).toBe('Leser');
    expect(role(created({ ...READERS, names }), 'tr')).toBe('Readers');
    expect(role(created({ name: 'readers' }), 'tr')).toBe('readers');
  });

  it('knows a role that is for one resource only', () => {
    const payload = { change: 'given', subject: BOB, role: { key: 'readers' }, changedBy: ALICE };
    const given = (more: object): AuditRecord =>
      record('access.assignments.changed.v2', { ...payload, ...more });
    expect(activityOf(given({ resource: { type: 'item', id: '7' } }), 'en')?.forOneItem).toBe(true);
    expect(activityOf(given({}), 'en')?.forOneItem).toBeUndefined();
  });

  it('leaves out who did it in a record from before that was known', () => {
    const before = record('access.role.changed.v2', { change: 'created', after: READERS });
    expect(activityOf(before, 'en')?.actor).toBeUndefined();
    expect(activityOf(record('tenancy.member.removed.v1', {}, BOB), 'en')?.actor).toBeUndefined();
  });

  it.each([
    [record('access.role.changed.v1', { roleId: ROLE }), 'role-changed-unnamed'],
    [roleChange({ change: 'created', after: 'readers' }), 'role-changed-unnamed'],
    [roleChange({ change: 'updated', before: null, after: { name: 42 } }), 'role-changed-unnamed'],
    [record('access.assignments.changed.v2', { change: 'given', role: null }), 'other'],
    [record('entitlement.plan.changed.v1', { plan: 7 }), 'other'],
  ])('is general when the payload does not hold what it needs: %j', (given, sentence) => {
    expect(activityOf(given, 'en')?.sentence).toBe(sentence);
  });
});

describe('the recent activities', () => {
  it('are the first ten, without the records that say the same again', () => {
    const repeated = [
      'access.assignments.changed.v1',
      'access.membership.applied.v1',
      'tenancy.invitation.accepted.v1',
    ].map((type) => record(type, {}, BOB));
    const joined = Array.from({ length: 12 }, (_, index) => ({
      ...record('tenancy.member.added.v1', {}, BOB),
      id: String(index),
    }));
    const activities = recentActivities([...repeated, ...joined], 'en');
    expect(activities.map(({ id }) => id)).toEqual(joined.slice(0, 10).map(({ id }) => id));
    expect(activities[0]).toMatchObject({
      type: 'tenancy.member.added.v1',
      occurredAt: '2026-12-15T10:00:00.000Z',
      sentence: 'member-added',
    });
    expect(recentActivities(repeated, 'en')).toEqual([]);
  });
});
