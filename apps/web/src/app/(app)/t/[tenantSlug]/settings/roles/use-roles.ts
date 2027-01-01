import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { apiPath } from '@workspace/web-core';
import { rolesQueryKey, rolesSchema, type Roles } from '../../../../../../lib/tenant-schemas.ts';
import { bff } from '../../bff.ts';

/**
 * The roles of one tenant, read through the backend-for-frontend (/api/tenants/...), which adds the
 * user's token on the server. One query for every card that needs them.
 */
export function useRoles(tenantSlug: string): UseQueryResult<Roles> {
  return useQuery({
    queryKey: rolesQueryKey(tenantSlug),
    queryFn: () => bff().get(apiPath`/api/tenants/${tenantSlug}/roles`, rolesSchema),
  });
}
