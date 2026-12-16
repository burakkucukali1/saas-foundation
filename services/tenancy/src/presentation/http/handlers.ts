// Presentation layer: translates HTTP to use cases and back. registerOperations has already parsed
// params, query and body with the schemas in operations.ts, the same ones openapi.json publishes.
import { principalOf } from '@workspace/auth';
import { bindRequestTenant, HttpProblem, type OperationHandlers } from '@workspace/http';
import type { z } from 'zod';
import { TenantAccessDeniedError, type TenantUseCases } from '../../application/tenants.ts';
import type { Tenant } from '../../domain/tenant.ts';
import type { tenantOperations, tenantSchema } from './operations.ts';

/** What callers see of a tenant; placement and timestamps stay inside the platform. */
function toJson(tenant: Tenant): z.input<typeof tenantSchema> {
  return { id: tenant.id, slug: tenant.slug, name: tenant.name };
}

/** Maps errors of the inner layers to problem responses; anything else stays a 500. */
function toHttpProblem(error: unknown): unknown {
  if (error instanceof TenantAccessDeniedError) return new HttpProblem(403);
  return error;
}

export function tenantHandlers(
  tenants: TenantUseCases,
): OperationHandlers<typeof tenantOperations> {
  return {
    listMyTenants: async ({ query }, _request, response) => {
      const items = await tenants.listMyTenants(principalOf(response).subject, query.limit);
      response.json({ items: items.map(toJson) });
    },
    getTenant: async ({ params }, _request, response) => {
      const tenant = await tenants
        .getTenant(principalOf(response).subject, params.tenantSlug)
        .catch((error: unknown) => {
          throw toHttpProblem(error);
        });
      // A member's tenant, resolved by the server: its request line can be found by tenant (docs/adr/0017).
      bindRequestTenant(tenant.id);
      response.json(toJson(tenant));
    },
  };
}
