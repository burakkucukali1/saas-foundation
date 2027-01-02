// What a subject may do and may hand over, from its stored assignments. Shared by the API's use cases
// (access.ts) and the membership events' (memberships.ts), so a role given either way follows the
// same rule.
import {
  decide,
  isOwnerRole,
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

/** What a subject has in a tenant, as stored. */
export interface SubjectGrants {
  /** Whether the tenancy service's events say it is a member (docs/adr/0057). */
  readonly member: boolean;
  readonly assignments: readonly StoredGrant[];
}

/**
 * What every member may do, and the stored assignments with the permissions their roles hold today.
 * Nothing for who is no member, whatever is assigned to them (docs/adr/0067).
 */
export function resolveGrants(stored: SubjectGrants, catalog: Catalog): Grant[] {
  if (!stored.member) return [];
  const assigned = stored.assignments.map((grant): Grant => ({
    permissions:
      grant.role.kind === 'system'
        ? (catalog.systemRolePermissions(grant.role.key) ?? [])
        : (grant.permissions ?? []),
    scope: grant.scope,
  }));
  return [{ permissions: catalog.memberPermissions(), scope: { kind: 'tenant' } }, ...assigned];
}

/**
 * May the holder of these grants give this role, with these permissions, for this scope? It manages
 * the tenant's assignments and holds everything the role grants itself (no escalation). The owner
 * role is given by nobody, its holder included (docs/adr/0057).
 */
export function mayAssign(
  grants: readonly Grant[],
  role: RoleRef,
  permissions: readonly string[],
  scope: Scope,
  catalog: Catalog,
): boolean {
  return (
    !isOwnerRole(role) &&
    decide(grants, { permission: ACCESS_PERMISSIONS.assignmentsManage }, catalog) &&
    mayHandOver(grants, permissions, scope, catalog)
  );
}
