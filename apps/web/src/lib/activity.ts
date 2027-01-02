import { DEFAULT_LOCALE } from '../i18n/locales.ts';
import { roleRefSchema, type AuditRecord, type RoleRef } from './tenant-schemas.ts';

// What the activity page says about an audit record (docs/adr/0020, 0061). Event types and payloads
// belong to the services that publish them, so a payload is read defensively, as untyped data, and a
// type this app does not know gets a general sentence, never its code.

/** How many activities the page shows. */
export const RECENT_ACTIVITIES = 10;

/** What happened, as the key of a sentence in the messages with the values it needs. */
export interface Activity {
  readonly sentence: string;
  /** The user who did it, where the record says so. */
  readonly actor?: string | undefined;
  /** The user it was done to. */
  readonly member?: string | undefined;
  readonly values?: Readonly<Record<string, string>>;
  /** The role is for one resource only, not for the whole workspace. */
  readonly forOneItem?: true;
  /** The role an invitation offers, which the record names by key or id only (docs/adr/0066). */
  readonly offered?: RoleRef;
}

export interface RecentActivity extends Activity {
  readonly id: string;
  readonly type: string;
  readonly occurredAt: string;
}

/**
 * Records that say again, for the services, what another one says for people: what a subject may do
 * changed, a membership was applied, and an invitation was accepted (the member joined). The first
 * one stands alone in records from before docs/adr/0061, and says too little to be a sentence.
 */
const REPEATED: readonly string[] = [
  'access.assignments.changed.v1',
  'access.membership.applied.v1',
  'tenancy.invitation.accepted.v1',
];

type Payload = AuditRecord['payload'];

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

/** A role's name in a language, or its key: `name` in a role's state (docs/adr/0060), else `key`. */
function roleIn(state: unknown, locale: string): string | undefined {
  const names = field(state, 'names');
  return (
    text(field(names, locale)) ??
    text(field(names, DEFAULT_LOCALE)) ??
    text(field(state, 'name')) ??
    text(field(state, 'key'))
  );
}

function roleChange(payload: Payload, locale: string): Activity {
  const actor = text(payload['changedBy']);
  const before = roleIn(payload['before'], locale);
  const after = roleIn(payload['after'], locale);
  const change = payload['change'];
  if (change === 'created' && after !== undefined) {
    return { sentence: 'role-created', actor, values: { role: after } };
  }
  if (change === 'deleted' && before !== undefined) {
    return { sentence: 'role-deleted', actor, values: { role: before } };
  }
  if (change !== 'updated' || before === undefined || after === undefined) {
    return { sentence: 'role-changed-unnamed', actor };
  }
  return before === after
    ? { sentence: 'role-changed', actor, values: { role: after } }
    : { sentence: 'role-renamed', actor, values: { before, role: after } };
}

function assignmentChange(payload: Payload, locale: string): Activity {
  const role = roleIn(payload['role'], locale);
  if (role === undefined) return { sentence: 'other' };
  return {
    sentence: payload['change'] === 'taken' ? 'role-taken' : 'role-given',
    actor: text(payload['changedBy']),
    member: text(payload['subject']),
    values: { role },
    ...(payload['resource'] === undefined ? {} : { forOneItem: true }),
  };
}

/** Who made a change of the plan or the subscription; undefined in a record from before 0066. */
function actorKind(payload: Payload): string | undefined {
  return text(field(payload['actor'], 'kind'));
}

function actingUser(payload: Payload): string | undefined {
  return text(field(payload['actor'], 'subject'));
}

function planChange(payload: Payload): Activity {
  const before = text(payload['previousPlan']);
  const plan = text(payload['plan']);
  if (before === undefined || plan === undefined) return { sentence: 'other' };
  const values = { before, plan };
  switch (actorKind(payload)) {
    case 'user':
      return { sentence: 'plan-changed-by', actor: actingUser(payload), values };
    case 'operator':
      return { sentence: 'plan-changed-support', values };
    case 'system':
      return { sentence: 'plan-changed-system', values };
    default:
      return { sentence: 'plan-changed', values };
  }
}

function subscriptionState(payload: Payload): string {
  if (payload['status'] === 'ended') return 'ended';
  if (payload['status'] === 'past-due') return 'past-due';
  return payload['cancelAtPeriodEnd'] === true ? 'cancelled' : 'active';
}

function subscriptionChange(payload: Payload): Activity {
  const state = subscriptionState(payload);
  const kind = actorKind(payload);
  // A user ends the subscription or keeps it; that a payment failed is nobody's deed.
  if (kind === 'user' && (state === 'cancelled' || state === 'active')) {
    return { sentence: `subscription-${state}-by`, actor: actingUser(payload) };
  }
  return { sentence: `subscription-${state}${kind === 'system' ? '-system' : ''}` };
}

function invitation(payload: Payload): Activity {
  const offered = roleRefSchema.safeParse(payload['role']);
  return {
    sentence: 'invitation-created',
    actor: text(payload['invitedBy']),
    ...(offered.success ? { offered: offered.data } : {}),
  };
}

function operatorAction(payload: Payload): Activity {
  return { sentence: payload['action'] === 'plan.change' ? 'operator-changed' : 'operator-looked' };
}

/** What a record says; undefined for one that only repeats another. */
export function activityOf(record: AuditRecord, locale: string): Activity | undefined {
  const { payload } = record;
  if (REPEATED.includes(record.type)) return undefined;
  switch (record.type) {
    case 'access.role.changed.v1':
      return { sentence: 'role-changed-unnamed' };
    case 'access.role.changed.v2':
      return roleChange(payload, locale);
    case 'access.assignments.changed.v2':
      return assignmentChange(payload, locale);
    case 'tenancy.member.added.v1':
      return { sentence: 'member-added', member: record.subject };
    case 'tenancy.member.removed.v1':
      return {
        sentence: 'member-removed',
        actor: text(payload['removedBy']),
        member: record.subject,
      };
    case 'tenancy.tenant.provisioned.v1':
      return { sentence: 'workspace-created' };
    case 'tenancy.invitation.created.v1':
      return invitation(payload);
    case 'tenancy.invitation.revoked.v1':
      return payload['reason'] === 'not-sent'
        ? { sentence: 'invitation-not-sent' }
        : { sentence: 'invitation-revoked', actor: text(payload['revokedBy']) };
    case 'entitlement.plan.changed.v1':
      return planChange(payload);
    case 'entitlement.limit.reached.v1':
      return { sentence: 'limit-reached', values: { meter: text(payload['meter']) ?? '' } };
    case 'billing.subscription.changed.v1':
      return subscriptionChange(payload);
    case 'tenancy.operator.acted.v1':
    case 'entitlement.operator.acted.v1':
      return operatorAction(payload);
    default:
      return { sentence: 'other' };
  }
}

/** The latest activities for people, in the order of the records (newest first). */
export function recentActivities(
  records: readonly AuditRecord[],
  locale: string,
): RecentActivity[] {
  return records
    .flatMap((record) => {
      const activity = activityOf(record, locale);
      const { id, type, occurredAt } = record;
      return activity === undefined ? [] : [{ id, type, occurredAt, ...activity }];
    })
    .slice(0, RECENT_ACTIVITIES);
}
