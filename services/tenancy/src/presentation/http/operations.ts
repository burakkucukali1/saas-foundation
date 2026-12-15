// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Every operation requires a valid access token (Bearer, from Keycloak; docs/adr/0009) and answers
// 401 without one. Tenants are read as the caller sees them: only those they are a member of.
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { z } from 'zod';
import { TENANT_SLUG } from '../../domain/tenant.ts';

export const API_INFO: ApiInfo = {
  title: 'tenancy service',
  version: '0.1.0',
  description:
    'The tenant registry and memberships. Every operation requires a Bearer access token; a tenant the caller is not a member of answers 403, whether or not it exists.',
};

export const tenantSchema = z.strictObject({
  id: z.uuid(),
  slug: z.string().regex(TENANT_SLUG),
  name: z.string(),
});

export const tenantParams = z.strictObject({ tenantSlug: z.string().regex(TENANT_SLUG) });

export const listTenantsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

export const tenantOperations = [
  {
    operationId: 'listMyTenants',
    method: 'get',
    path: '/me/tenants',
    summary: "The caller's tenants, by slug",
    query: listTenantsQuery,
    responses: {
      200: {
        description: 'The tenants the caller is a member of',
        schema: z.strictObject({ items: z.array(tenantSchema) }),
      },
    },
    problems: [401],
  },
  {
    operationId: 'getTenant',
    method: 'get',
    path: '/tenants/:tenantSlug',
    summary: 'A tenant the caller is a member of',
    params: tenantParams,
    responses: { 200: { description: 'The tenant', schema: tenantSchema } },
    problems: [401, 403],
  },
] as const satisfies readonly ApiOperation[];
