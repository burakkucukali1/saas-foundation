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

/** What people call a role, by language (docs/adr/0060): `{ en: 'Reader', de: 'Leser', … }`. */
export type RoleNames = Readonly<Record<string, string>>;

export interface Role {
  readonly id: string;
  /** Names the role for programs and for the audit trail: made once, and never changed. */
  readonly key: string;
  readonly names: RoleNames;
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
  /** The languages a role has a name in; the first is the default. */
  locales(): readonly [string, ...string[]];
  /** The system roles and what people call them: names a tenant's role must not take. */
  systemRoles(): readonly { readonly key: string; readonly names: RoleNames }[];
  /** Permissions of a system role; undefined for a key that is none. */
  systemRolePermissions(key: string): readonly string[] | undefined;
}

export interface DecisionQuery {
  readonly permission: string;
  /** Absent (or undefined): the request is about the whole tenant. */
  readonly resource?: { readonly type: string; readonly id: string } | undefined;
}

export const ROLE_KEY = /^[a-z][a-z0-9-]{0,62}$/;
export const MAX_ROLE_NAME = 63;
/** Not in a name: control, format and other characters nobody sees, and separators of lines. */
const REFUSED_IN_ROLE_NAMES = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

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

/** So many that a change of two such roles, with the longest keys and names, still fits into one event. */
export const MAX_ROLE_PERMISSIONS = 190;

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

/** The names of a role, checked: one for every language of the catalog and for no other. */
function checkedNames(names: RoleNames, locales: readonly string[]): RoleNames {
  const unknown = Object.keys(names).filter((locale) => !locales.includes(locale));
  if (unknown.length > 0) throw new AccessRuleError(`Not a language: ${unknown.join(', ')}`);
  return Object.fromEntries(
    locales.map((locale) => {
      const name = (names[locale] ?? '').normalize('NFC').trim();
      if (name === '' || name.length > MAX_ROLE_NAME || REFUSED_IN_ROLE_NAMES.test(name)) {
        throw new AccessRuleError(
          `A role has a name of 1 to ${String(MAX_ROLE_NAME)} characters in every language: ${locale}.`,
        );
      }
      return [locale, name];
    }),
  );
}

/**
 * The key of a new role: its name in the default language as lowercase ASCII, for people who read the
 * audit trail, and the start of its id, which makes it unique.
 */
export function roleKey(name: string, id: string): string {
  const words = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return `${words === '' ? 'role' : words}-${id.slice(0, 8)}`;
}

/**
 * Does a name read like that of a system role in any language, whatever the case and the form of its
 * letters (such as the wide ones)? Letters of another script that look alike are not noticed.
 */
export function readsLikeSystemRole(names: RoleNames, catalog: Catalog): boolean {
  const folded = (name: string): string[] =>
    catalog.locales().map((locale) => name.normalize('NFKC').toLocaleLowerCase(locale));
  const taken = new Set(
    catalog
      .systemRoles()
      .flatMap((role) => Object.values(role.names))
      .flatMap(folded),
  );
  return Object.values(names)
    .flatMap(folded)
    .some((name) => taken.has(name) || catalog.systemRolePermissions(name) !== undefined);
}

/** What a role is made of, and what an edit replaces. */
export interface RoleInput {
  readonly names: RoleNames;
  readonly permissions: readonly string[];
}

/** What a caller from before docs/adr/0060 sends: one name. */
export interface OneNameRoleInput {
  readonly name: string;
  readonly permissions: readonly string[];
}

/**
 * The names an input stands for. One name is the name in every language; but when it is the one an
 * older caller reads of the role it edits, the role keeps all its names.
 */
export function withNames(
  input: RoleInput | OneNameRoleInput,
  catalog: Catalog,
  current?: Role,
): RoleInput {
  if ('names' in input) return input;
  const { name, permissions } = input;
  const locales = catalog.locales();
  if (current?.names[locales[0]] === name.normalize('NFC').trim()) {
    return { names: current.names, permissions };
  }
  return { names: Object.fromEntries(locales.map((locale) => [locale, name])), permissions };
}

/** A tenant role, checked: a name in every language and a permission at least, all of the catalog. */
function checkedRole(
  identity: Pick<Role, 'id' | 'createdAt'> & { readonly key?: string },
  input: RoleInput,
  catalog: Catalog,
): Role {
  const names = checkedNames(input.names, catalog.locales());
  const permissions = [...new Set(input.permissions)].sort();
  if (permissions.length === 0 || permissions.length > MAX_ROLE_PERMISSIONS) {
    throw new AccessRuleError(`A role holds 1 to ${String(MAX_ROLE_PERMISSIONS)} permissions.`);
  }
  const unknown = unknownPermissions(permissions, catalog);
  if (unknown.length > 0) {
    throw new AccessRuleError(`Not in the permission catalog: ${unknown.join(', ')}`);
  }
  const { id, createdAt } = identity;
  const key = identity.key ?? roleKey(names[catalog.locales()[0]] ?? '', id);
  return { id, key, names, permissions, createdAt };
}

/** A new tenant role, with a key of its own. */
export function createRole(
  { id, ...input }: RoleInput & { readonly id: string },
  catalog: Catalog,
  createdAt: Date,
): Role {
  return checkedRole({ id, createdAt }, input, catalog);
}

/**
 * A tenant role with new names and permissions, checked as a new one is. It keeps its id, its key and
 * its creation time.
 */
export function editRole(existing: Role, input: RoleInput, catalog: Catalog): Role {
  return checkedRole(existing, input, catalog);
}

/** Does the edit change anything? Permissions compare as sets. */
export function sameRole(a: Role, b: Role): boolean {
  const left = [...new Set(a.permissions)].sort();
  const right = [...new Set(b.permissions)].sort();
  const locales = [...new Set([...Object.keys(a.names), ...Object.keys(b.names)])];
  return (
    locales.every((locale) => a.names[locale] === b.names[locale]) &&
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
