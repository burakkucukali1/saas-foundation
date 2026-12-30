// What a subject may do and may hand over, from its stored assignments. Shared by the API's use cases
// (access.ts) and the membership events' (memberships.ts), so a role given either way follows the
// same rule.
import {
  decide,
  mayHandOver,
  type Catalog,
  type Grant,
  type RoleRef,
  type Scope,
} from '../domain/access.ts';

/** The permissions of the access service's own operations (also in the catalog, contracts). */
export const ACCESS_PERMISSIONS = {
  rolesRead: 'access.roles.read',
  rolesManage: 'access.roles.manage',
  assignmentsRead: 'access.assignments.read',
  assignmentsManage: 'access.assignments.manage',
} as const;

/** An assignment of a subject as stored: tenant roles carry their permissions, system roles none. */
export interface StoredGrant {
  readonly role: RoleRef;
  /** The tenant role's permissions; undefined for a system role, resolved from the catalog. */
  readonly permissions: readonly string[] | undefined;
  readonly scope: Scope;
}

/** The stored assignments with the permissions their roles hold today. */
export function resolveGrants(stored: readonly StoredGrant[], catalog: Catalog): Grant[] {
  return stored.map((grant) => ({
    permissions:
      grant.role.kind === 'system'
        ? (catalog.systemRolePermissions(grant.role.key) ?? [])
        : (grant.permissions ?? []),
    scope: grant.scope,
  }));
}

/**
 * May the holder of these grants give a role with these permissions for this scope? It manages the
 * tenant's assignments and holds everything the role grants itself (no escalation).
 */
export function mayAssign(
  grants: readonly Grant[],
  permissions: readonly string[],
  scope: Scope,
  catalog: Catalog,
): boolean {
  return (
    decide(grants, { permission: ACCESS_PERMISSIONS.assignmentsManage }, catalog) &&
    mayHandOver(grants, permissions, scope, catalog)
  );
}
