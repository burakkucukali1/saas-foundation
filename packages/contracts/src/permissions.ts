// The permission catalog (docs/adr/0013): every permission any service checks, defined in code.
// Roles are data (per tenant, in the access service) and refer to these keys; a key removed from
// here makes every role that still names it show up as flagged, and it grants nothing any more.
// The words people read for each key, in every language, are the web app's: `permissions` in
// apps/web/messages (docs/adr/0060); a test there fails when a key has none.
// Never use a removed key again for another meaning: those roles would grant it again unreviewed.

import type { Locale } from './locales.ts';

/** `<service>.<resource>.<action>`: the service that checks it comes first. */
export const PERMISSION_KEY = /^[a-z][a-z0-9]{1,29}\.[a-z][a-z0-9-]{0,62}\.[a-z][a-z0-9-]{0,62}$/;

/** Each permission with what it lets its holder do, for people who build roles. */
export const PERMISSIONS = {
  'access.roles.read': "List the tenant's roles",
  'access.roles.manage': "Create and delete the tenant's roles",
  'access.assignments.read': 'List who holds which role in the tenant',
  'access.assignments.manage': 'Give and take back roles in the tenant',
  'tenancy.members.read': "List the tenant's members, with their names and email addresses",
  'tenancy.members.manage': 'Add members to the tenant and remove them',
  // Generated services: `pnpm service:new` adds a block above the end marker, and
  // `pnpm project:remove-sample` removes the sample's block.
  // sample:begin
  'sample.notes.read': 'Read notes',
  'sample.notes.write': 'Create notes',
  // sample:end
  // entitlement:begin
  'entitlement.entitlements.read': "See the tenant's plan, features, limits and usage",
  // Removed: entitlement.usage.record. Only the service that measures it records usage (docs/adr/0068).
  // entitlement:end
  // audit:begin
  'audit.records.read': "See the tenant's audit records",
  // audit:end
  // notification:begin
  'notification.notifications.read':
    "See the tenant's notifications, and get them by email at one's own address",
  // notification:end
  // billing:begin
  'billing.subscription.read': "See the tenant's subscription and invoices",
  'billing.subscription.manage':
    "Start, change, cancel and resume the tenant's subscription with the payment provider",
  // billing:end
  // generated-services:end
} as const satisfies Readonly<Record<string, string>>;

export type Permission = keyof typeof PERMISSIONS;

export const PERMISSION_KEYS: readonly Permission[] = Object.keys(PERMISSIONS).filter(
  (key): key is Permission => key in PERMISSIONS,
);

const KNOWN: ReadonlySet<string> = new Set(PERMISSION_KEYS);

/** True for a permission of the catalog; anything else grants nothing. */
export function isPermission(value: string): value is Permission {
  return KNOWN.has(value);
}

/**
 * Roles every tenant has without creating them, defined in code. `owner` holds every permission of
 * the catalog; provisioning gives it to a tenant's first user (Stage 8).
 */
export const SYSTEM_ROLES = {
  owner: {
    names: { en: 'Owner', de: 'Inhaber', tr: 'Sahip' },
    description: 'Everything in the tenant',
    permissions: PERMISSION_KEYS,
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      /** What people call it, in every language (docs/adr/0060). */
      readonly names: Readonly<Record<Locale, string>>;
      readonly description: string;
      readonly permissions: readonly Permission[];
    }
  >
>;

/**
 * What every member of a tenant may do without any role (docs/adr/0057): see who is in it and which
 * roles there are. Reading only; invitations are not part of it.
 */
export const MEMBER_PERMISSIONS = [
  'access.roles.read',
  'access.assignments.read',
  'tenancy.members.read',
] as const satisfies readonly Permission[];

export type SystemRole = keyof typeof SYSTEM_ROLES;

export const SYSTEM_ROLE_KEYS: readonly SystemRole[] = Object.keys(SYSTEM_ROLES).filter(
  (key): key is SystemRole => key in SYSTEM_ROLES,
);
