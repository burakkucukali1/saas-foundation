import type { Role, Roles } from '../../src/lib/tenant-schemas.ts';

// Fictional roles for the tests, as the access service answers them (docs/adr/0060).

/** The same name in every language, as a role of before docs/adr/0060 has it. */
export const named = (name: string): Role['names'] => ({ en: name, de: name, tr: name });

export const OWNER: Roles['systemRoles'][number] = {
  key: 'owner',
  names: { en: 'Owner', de: 'Inhaber', tr: 'Sahip' },
  permissions: ['demo.items.read'],
};

export function roleOf(id: string, name: string, permissions = ['demo.items.read']): Role {
  return { id, key: name, names: named(name), permissions };
}
