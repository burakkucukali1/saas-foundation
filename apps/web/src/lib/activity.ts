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

/** The record's most telling fact, shown next to its label; undefined when it has none. */
export function activityDetail(record: AuditRecord): string | undefined {
  const { payload } = record;
  switch (activityKey(record.type)) {
    case 'access-role-changed':
      return text(payload['roleId']);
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
    default:
      return record.subject;
  }
}
