'use client';

import { useQuery } from '@tanstack/react-query';
import { apiPath, createApiClient } from '@workspace/web-core';
import type { ReactNode } from 'react';
import { permissionsSchema } from '../../lib/tenant-schemas.ts';
import { PermissionsProvider } from './permissions.tsx';

/** A changed role shows in the sidebar with the next full load, or after this long. */
const FRESH_MS = 5 * 60_000;
const NONE: readonly string[] = [];

/**
 * What the user may do in a tenant, for the sidebar's links (docs/adr/0062). Asked from the browser,
 * because the sidebar stays while the tenant changes, like the upgrade. Until there is an answer, and
 * without one, a link that needs a permission is not shown. The pages get theirs from the server.
 */
export function TenantPermissions({
  tenantSlug,
  children,
}: {
  readonly tenantSlug: string;
  readonly children: ReactNode;
}): ReactNode {
  const { data } = useQuery({
    queryKey: ['permissions', tenantSlug],
    queryFn: () =>
      createApiClient({ baseUrl: window.location.origin }).get(
        apiPath`/api/tenants/${tenantSlug}/permissions`,
        permissionsSchema,
      ),
    staleTime: FRESH_MS,
    retry: false,
  });
  return <PermissionsProvider held={data?.permissions ?? NONE}>{children}</PermissionsProvider>;
}
