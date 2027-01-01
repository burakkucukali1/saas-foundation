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
export function roleChoices(roles: Pick<Roles, 'systemRoles' | 'items'>): RoleChoice[] {
  return [
    ...roles.systemRoles
      .filter((role) => role.key !== OWNER)
      .map((role) => ({
        value: roleValue({ kind: 'system', key: role.key }),
        label: role.key,
      })),
    ...[...roles.items]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((role) => ({ value: roleValue({ kind: 'tenant', roleId: role.id }), label: role.name })),
  ];
}

/** A role's name for the list: the system role's key, the tenant role's name, or its id. */
export function roleLabel(role: RoleRef, roles: Pick<Roles, 'items'> | undefined): string {
  if (role.kind === 'system') return role.key;
  return roles?.items.find((each) => each.id === role.roleId)?.name ?? role.roleId;
}
