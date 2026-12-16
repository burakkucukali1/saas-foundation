import { z } from 'zod';

// The patterns follow services/tenancy (TENANT_SLUG) and services/access (ROLE_NAME); the services
// check them again, so a drift refuses input early but never lets anything through.
// Shapes of the tenant data, shared by the backend-for-frontend (which reads the services) and the
// browser (which reads the backend-for-frontend). Tolerant readers: only the fields the pages use.

/** A slug as the tenancy service makes them; anything else is never sent. */
export const TENANT_SLUG = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
/** A role name as the access service accepts it. */
export const ROLE_NAME = /^[a-z][a-z0-9-]{0,62}$/;

export const tenantSchema = z.object({
  id: z.uuid(),
  slug: z.string().regex(TENANT_SLUG),
  // No length limit here: the tenancy service sets none, and a stricter reader would break every page.
  name: z.string(),
});

export const roleSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  permissions: z.array(z.string()),
});

export const rolesSchema = z.object({
  systemRoles: z.array(z.object({ key: z.string(), permissions: z.array(z.string()) })),
  items: z.array(roleSchema),
});

/** What the browser may send to create a role; the access service checks it again. */
export const newRoleSchema = z.strictObject({
  name: z.string().regex(ROLE_NAME),
  permissions: z.array(z.string().min(1).max(200)).min(1).max(20),
});

export type Tenant = z.infer<typeof tenantSchema>;
export type Role = z.infer<typeof roleSchema>;
export type Roles = z.infer<typeof rolesSchema>;
export type NewRole = z.infer<typeof newRoleSchema>;

/** The query key of a tenant's roles, the same on the server (prefetch) and in the browser. */
export function rolesQueryKey(tenantSlug: string): readonly ['tenant', string, 'roles'] {
  return ['tenant', tenantSlug, 'roles'];
}
