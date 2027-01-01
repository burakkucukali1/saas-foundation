// Domain of the access service (docs/adr/0013): who may do what in a tenant. Pure rules, no I/O.
// Permissions are defined in code (the catalog, passed in), roles are data, and an assignment gives a
// subject one role in one tenant, for the whole tenant or for one resource. Deny by default: only a
// permission of the catalog allows, held through an assignment whose scope covers the request, or as
// a member of the tenant (docs/adr/0057).

/** What a decision may cover: the whole tenant, or one resource of it. */
export type Scope =
  | { readonly kind: 'tenant' }
  | { readonly kind: 'resource'; readonly type: string; readonly id: string };

/** The role of an assignment: one the catalog defines for every tenant, or one of the tenant's own. */
export type RoleRef =
  | { readonly kind: 'system'; readonly key: string }
  | { readonly kind: 'tenant'; readonly roleId: string };

export interface Role {
  readonly id: string;
  readonly name: string;
  readonly permissions: readonly string[];
  readonly createdAt: Date;
}

export interface Assignment {
  readonly id: string;
  readonly subject: string;
  readonly role: RoleRef;
  readonly scope: Scope;
  readonly createdAt: Date;
}

/** An assignment with the permissions its role holds today. */
export interface Grant {
  readonly permissions: readonly string[];
  readonly scope: Scope;
}

/** The permission catalog and the system roles, as the domain needs them. */
export interface Catalog {
  isPermission(key: string): boolean;
  /** Every permission of the catalog: what a tenant role may name. */
  permissions(): readonly string[];
  /** What every member of a tenant may do tenant-wide without a role (docs/adr/0057). */
  memberPermissions(): readonly string[];
  /** Permissions of a system role; undefined for a key that is none. */
  systemRolePermissions(key: string): readonly string[] | undefined;
}

export interface DecisionQuery {
  readonly permission: string;
  /** Absent (or undefined): the request is about the whole tenant. */
  readonly resource?: { readonly type: string; readonly id: string } | undefined;
}

export const ROLE_NAME = /^[a-z][a-z0-9-]{0,62}$/;

/** The form of a permission key, as PERMISSION_KEY in @workspace/contracts; a test keeps them equal. */
export const PERMISSION_KEY_FORM =
  /^[a-z][a-z0-9]{1,29}\.[a-z][a-z0-9-]{0,62}\.[a-z][a-z0-9-]{0,62}$/;

/**
 * The system role that holds every permission. A tenant always keeps one tenant-wide holder of it,
 * or nobody could manage the tenant's access any more. The catalog (@workspace/contracts) defines it;
 * a test keeps the two in step.
 */
export const OWNER_ROLE = 'owner';

/**
 * Is this the owner role? A tenant has one owner, the one it was provisioned with: nobody gives the
 * role to anyone, for any scope (docs/adr/0057).
 */
export function isOwnerRole(role: RoleRef): boolean {
  return role.kind === 'system' && role.key === OWNER_ROLE;
}

/** Is this a tenant-wide assignment of the owner role? */
export function isTenantOwner(assignment: Pick<Assignment, 'role' | 'scope'>): boolean {
  return isOwnerRole(assignment.role) && assignment.scope.kind === 'tenant';
}

export const MAX_ROLE_PERMISSIONS = 200;

export class AccessRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccessRuleError';
  }
}

/** Does an assignment with this scope cover a request for this resource (none: the tenant)? */
export function covers(scope: Scope, resource: DecisionQuery['resource']): boolean {
  if (scope.kind === 'tenant') return true;
  return resource?.type === scope.type && resource.id === scope.id;
}

/**
 * The decision: allowed only for a permission of the catalog that one of the grants holds with a
 * scope covering the request. A resource-scoped grant never covers a tenant-wide request.
 */
export function decide(grants: readonly Grant[], query: DecisionQuery, catalog: Catalog): boolean {
  if (!catalog.isPermission(query.permission)) return false;
  return grants.some(
    (grant) => grant.permissions.includes(query.permission) && covers(grant.scope, query.resource),
  );
}

/** The permissions the grants allow for the whole tenant, in the catalog's order. */
export function tenantPermissions(grants: readonly Grant[], catalog: Catalog): readonly string[] {
  return catalog.permissions().filter((permission) => decide(grants, { permission }, catalog));
}

/** Permissions a role still names that the catalog no longer has: they grant nothing (flagged). */
export function unknownPermissions(
  permissions: readonly string[],
  catalog: Catalog,
): readonly string[] {
  return permissions.filter((permission) => !catalog.isPermission(permission));
}

/** A new tenant role, checked: a valid name and at least one permission, all of the catalog. */
export function createRole(
  input: { readonly id: string; readonly name: string; readonly permissions: readonly string[] },
  catalog: Catalog,
  createdAt: Date,
): Role {
  if (!ROLE_NAME.test(input.name)) {
    throw new AccessRuleError('A role name is 1 to 63 lowercase letters, digits and hyphens.');
  }
  const permissions = [...new Set(input.permissions)].sort();
  if (permissions.length === 0 || permissions.length > MAX_ROLE_PERMISSIONS) {
    throw new AccessRuleError(`A role holds 1 to ${String(MAX_ROLE_PERMISSIONS)} permissions.`);
  }
  const unknown = unknownPermissions(permissions, catalog);
  if (unknown.length > 0) {
    throw new AccessRuleError(`Not in the permission catalog: ${unknown.join(', ')}`);
  }
  return { id: input.id, name: input.name, permissions, createdAt };
}

/**
 * A tenant role with a new name and permissions, checked as a new one is. It keeps its id and its
 * creation time.
 */
export function editRole(
  existing: Role,
  input: { readonly name: string; readonly permissions: readonly string[] },
  catalog: Catalog,
): Role {
  return createRole({ id: existing.id, ...input }, catalog, existing.createdAt);
}

/** Does the edit change anything? Permissions compare as sets. */
export function sameRole(a: Role, b: Role): boolean {
  const left = [...new Set(a.permissions)].sort();
  const right = [...new Set(b.permissions)].sort();
  return (
    a.name === b.name &&
    left.length === right.length &&
    left.every((permission, index) => right[index] === permission)
  );
}

/**
 * No escalation: a caller may give or take away a role only when it holds every permission of that
 * role itself, with a scope that covers the assignment's. Unknown permissions grant nothing, so they
 * are not required.
 */
export function mayHandOver(
  callerGrants: readonly Grant[],
  permissions: readonly string[],
  scope: Scope,
  catalog: Catalog,
): boolean {
  const resource = scope.kind === 'resource' ? { type: scope.type, id: scope.id } : undefined;
  return permissions
    .filter((permission) => catalog.isPermission(permission))
    .every((permission) => decide(callerGrants, { permission, resource }, catalog));
}
