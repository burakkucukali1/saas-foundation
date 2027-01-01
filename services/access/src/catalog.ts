// The permission catalog and the system roles of @workspace/contracts, as the domain's Catalog port.
// The application layer cannot import the contracts package (.dependency-cruiser.mjs), so the
// composition root hands this in.
import {
  isPermission,
  LOCALES,
  MEMBER_PERMISSIONS,
  PERMISSION_KEYS,
  SYSTEM_ROLE_KEYS,
  SYSTEM_ROLES,
  type SystemRole,
} from '@workspace/contracts';
import type { Catalog } from './domain/access.ts';

function isSystemRole(key: string): key is SystemRole {
  return (SYSTEM_ROLE_KEYS as readonly string[]).includes(key);
}

export const contractsCatalog: Catalog = {
  isPermission,
  permissions: () => PERMISSION_KEYS,
  memberPermissions: () => MEMBER_PERMISSIONS,
  locales: () => LOCALES,
  systemRoles: () => SYSTEM_ROLE_KEYS.map((key) => ({ key, names: SYSTEM_ROLES[key].names })),
  systemRolePermissions: (key) => (isSystemRole(key) ? SYSTEM_ROLES[key].permissions : undefined),
};
