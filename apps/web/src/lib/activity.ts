import { DEFAULT_LOCALE } from '../i18n/locales.ts';
import type { AuditRecord } from './tenant-schemas.ts';

// How the activity panel names and sums up an audit record (docs/adr/0020). Event types and payloads
// belong to the services that publish them: a type without a label shows its own name, and a payload
// is read defensively, as untyped data.

/** The message key of an event type: `access.role.changed.v1` is `access-role-changed`. */
export function activityKey(type: string): string {
  return type.replace(/\.v[0-9]+$/, '').replaceAll('.', '-');
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

/** A role's name in a language; its key (`name`) for a record from before docs/adr/0060. */
function nameOf(state: unknown, locale: string): string | undefined {
  const names = field(state, 'names');
  return (
    text(field(names, locale)) ?? text(field(names, DEFAULT_LOCALE)) ?? text(field(state, 'name'))
  );
}

/**
 * A role change by the role's name, `old → new` when it was renamed (version 2, docs/adr/0036);
 * by the role's id for version 1, which names no role.
 */
function roleDetail(payload: AuditRecord['payload'], locale: string): string | undefined {
  const before = nameOf(payload['before'], locale);
  const after = nameOf(payload['after'], locale);
  if (before !== undefined && after !== undefined && before !== after) {
    return `${before} → ${after}`;
  }
  return after ?? before ?? text(payload['roleId']);
}

/** The record's most telling fact, shown next to its label; undefined when it has none. */
export function activityDetail(record: AuditRecord, locale: string): string | undefined {
  const { payload } = record;
  switch (activityKey(record.type)) {
    case 'access-role-changed':
      return roleDetail(payload, locale);
    case 'entitlement-plan-changed': {
      const plan = text(payload['plan']);
      const previous = text(payload['previousPlan']);
      return plan === undefined
        ? undefined
        : previous === undefined
          ? plan
          : `${previous} → ${plan}`;
    }
    case 'entitlement-limit-reached':
      return text(payload['meter']);
    case 'tenancy-tenant-provisioned':
      return text(payload['placement']);
    case 'billing-subscription-changed': {
      const status = text(payload['status']);
      const plan = text(payload['plan']);
      return plan === undefined || status === undefined ? status : `${plan}: ${status}`;
    }
    // What an operator did (docs/adr/0038); the record's subject names the operator.
    case 'tenancy-operator-acted':
    case 'entitlement-operator-acted':
      return text(payload['action']);
    default:
      return record.subject;
  }
}
