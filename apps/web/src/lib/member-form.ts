import { byName, roleName } from './role-name.ts';
import type { Member, RoleRef, Roles } from './tenant-schemas.ts';

// The rules of the members panel, kept out of the component so they can be tested without a
// browser. The tenancy and access services check everything again.

/** What a member is called: their name, else their address, else their id. */
export function memberLabel(member: Pick<Member, 'subject' | 'name' | 'email'>): string {
  return member.name ?? member.email ?? member.subject;
}

/** A role as the value of a select option: `system:<key>` or `tenant:<id>`. */
export function roleValue(role: RoleRef): string {
  return role.kind === 'system' ? `system:${role.key}` : `tenant:${role.roleId}`;
}

/** The role of a select option's value; undefined for anything else. */
export function roleFromValue(value: string): RoleRef | undefined {
  const [kind, id] = value.split(/:(.*)/s);
  if (kind === 'system' && id !== undefined && id !== '') return { kind, key: id };
  if (kind === 'tenant' && id !== undefined && id !== '') return { kind, roleId: id };
  return undefined;
}

export interface RoleChoice {
  readonly value: string;
  readonly label: string;
}

/** The one system role nobody can be given: a tenant's owner is set when it is made (docs/adr/0057). */
const OWNER = 'owner';

/** Is this the role of a workspace's owner? The app neither gives it nor takes it away. */
export function isOwnerRole(role: RoleRef): boolean {
  return role.kind === 'system' && role.key === OWNER;
}

/** The roles a member can be given: the other system roles, then the tenant's own, by name. */
export function roleChoices(
  roles: Pick<Roles, 'systemRoles' | 'items'>,
  locale: string,
): RoleChoice[] {
  return [
    ...roles.systemRoles
      .filter((role) => role.key !== OWNER)
      .map((role) => ({
        value: roleValue({ kind: 'system', key: role.key }),
        label: roleName(role, locale),
      })),
    ...byName(roles.items, locale).map((role) => ({
      value: roleValue({ kind: 'tenant', roleId: role.id }),
      label: roleName(role, locale),
    })),
  ];
}

/** What a role is called in a language; undefined when it is not among the roles, as a deleted one. */
export function knownRoleName(
  role: RoleRef,
  roles: Pick<Roles, 'systemRoles' | 'items'> | undefined,
  locale: string,
): string | undefined {
  const known =
    role.kind === 'system'
      ? roles?.systemRoles.find((each) => each.key === role.key)
      : roles?.items.find((each) => each.id === role.roleId);
  return known === undefined ? undefined : roleName(known, locale);
}

/** What a role is called in a language; its key or id when the roles could not be read. */
export function roleLabel(
  role: RoleRef,
  roles: Pick<Roles, 'systemRoles' | 'items'> | undefined,
  locale: string,
): string {
  return knownRoleName(role, roles, locale) ?? (role.kind === 'system' ? role.key : role.roleId);
}
