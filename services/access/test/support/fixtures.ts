import type { Catalog, RoleNames } from '../../src/domain/access.ts';

// Fictional catalog, tenants and users for the unit tests. The real catalog lives in
// @workspace/contracts; these tests must not change when it grows.

export const READ = 'demo.items.read';
export const WRITE = 'demo.items.write';
export const REPORTS = 'demo.reports.read';
/** Was in the catalog once; roles may still name it. */
export const REMOVED = 'demo.legacy.purge';

export const ROLES_READ = 'access.roles.read';
export const ROLES_MANAGE = 'access.roles.manage';
export const ASSIGNMENTS_READ = 'access.assignments.read';
export const ASSIGNMENTS_MANAGE = 'access.assignments.manage';

export const CATALOG_PERMISSIONS = [
  READ,
  WRITE,
  REPORTS,
  ROLES_READ,
  ROLES_MANAGE,
  ASSIGNMENTS_READ,
  ASSIGNMENTS_MANAGE,
] as const;

/** A role's names: the same in every language, as a role of before docs/adr/0060 has them. */
export const named = (name: string): RoleNames => ({ en: name, de: name, tr: name });

export const testCatalog: Catalog = {
  locales: () => ['en', 'de', 'tr'],
  systemRoles: () => [{ key: 'owner', names: { en: 'Owner', de: 'Inhaber', tr: 'Sahip' } }],
  isPermission: (key) => (CATALOG_PERMISSIONS as readonly string[]).includes(key),
  permissions: () => CATALOG_PERMISSIONS,
  memberPermissions: () => [ROLES_READ, ASSIGNMENTS_READ],
  systemRolePermissions: (key) => (key === 'owner' ? CATALOG_PERMISSIONS : undefined),
};

export const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
export const OTHER_TENANT = '0b0b0b0b-0000-4000-8000-00000000000b';

export const OWNER = 'user-owner';
export const ADMIN = 'user-admin';
export const MEMBER = 'user-member';
export const STRANGER = 'user-stranger';

export const NOW = new Date('2026-12-15T10:00:00.000Z');

/** Deterministic UUIDs: 00000000-0000-4000-8000-000000000001, ...2, ... */
export function idSequence(): () => string {
  let next = 0;
  return () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, '0')}`;
}
