import 'server-only';
import { ApiError, apiPath, createApiClient, type ApiClient } from '@workspace/web-core';
import { z } from 'zod';
import {
  roleSchema,
  rolesSchema,
  TENANT_SLUG,
  tenantSchema,
  type NewRole,
  type Role,
  type Roles,
  type Tenant,
} from '../lib/tenant-schemas.ts';
import { currentAccessToken } from './access-token.ts';
import { webRuntime } from './runtime.ts';

export { NotSignedInError } from './access-token.ts';

// The tenant data pages may show, fetched from the services with the user's token. It returns data,
// never a token (.dependency-cruiser.mjs: pages-get-no-tokens). The tenant always comes from the
// tenancy service, which checks the membership; a slug from the URL is only a name to look up
// (docs/adr/0010).

async function client(service: 'tenancy' | 'access'): Promise<ApiClient> {
  const { config } = await webRuntime();
  return createApiClient({
    baseUrl: service === 'tenancy' ? config.tenancyUrl : config.accessUrl,
    headers: async () => ({ authorization: `Bearer ${await currentAccessToken()}` }),
  });
}

/** The signed-in user's tenants. */
export async function myTenants(): Promise<Tenant[]> {
  const tenancy = await client('tenancy');
  const { items } = await tenancy.get('/me/tenants', z.object({ items: z.array(tenantSchema) }));
  return items;
}

/**
 * The tenant of a slug, when the signed-in user is a member; undefined otherwise. The tenancy
 * service answers 403 alike for a tenant that exists and one that does not.
 */
export async function tenantBySlug(slug: string): Promise<Tenant | undefined> {
  if (!TENANT_SLUG.test(slug)) return undefined;
  const tenancy = await client('tenancy');
  try {
    return await tenancy.get(apiPath`/tenants/${slug}`, tenantSchema);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      return undefined;
    }
    throw error;
  }
}

/** The system roles and the tenant's own roles (needs access.roles.read in the tenant). */
export async function rolesOf(tenant: Tenant): Promise<Roles> {
  const access = await client('access');
  return access.get(apiPath`/v1/tenants/${tenant.id}/roles`, rolesSchema);
}

/** Logs a failed call that the page goes on without: the kind of failure and the status only. */
export async function reportFailure(what: string, error: unknown): Promise<void> {
  const { logger } = await webRuntime();
  logger.warn(
    {
      error: error instanceof Error ? error.name : 'unknown',
      status: error instanceof ApiError ? error.status : undefined,
    },
    what,
  );
}

/**
 * Deletes a role of the tenant (needs access.roles.manage and the role's permissions). The access
 * service then tells the services caching its decisions (access.role.changed.v1).
 */
export async function deleteRole(tenant: Tenant, roleId: string): Promise<void> {
  const access = await client('access');
  await access.request('DELETE', apiPath`/v1/tenants/${tenant.id}/roles/${roleId}`);
}

/** Creates a role of the tenant (needs access.roles.manage and the role's permissions). */
export async function createRole(tenant: Tenant, role: NewRole): Promise<Role> {
  const access = await client('access');
  const created = await access.request('POST', apiPath`/v1/tenants/${tenant.id}/roles`, {
    body: { name: role.name, permissions: role.permissions },
    schema: roleSchema,
  });
  if (created === undefined) throw new ApiError(502);
  return created;
}
