import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { makeQueryClient } from '@workspace/web-core';
import type { ReactNode } from 'react';
import { rolesHref } from '../../../../../../lib/navigation.ts';
import { rolesQueryKey } from '../../../../../../lib/tenant-schemas.ts';
import { reportFailure, rolesOf } from '../../../../../../server/tenant-data.ts';
import { Can } from '../../../../../_shell/permissions.tsx';
import { tenantViewer } from '../../viewer.ts';
import { TeamPage } from '../team-page.tsx';
import { NewRoleCard } from './new-role-card.tsx';
import { RolesCard } from './roles-card.tsx';

/** /t/{slug}/roles: the roles, and for who may manage them a new one (docs/adr/0058). */
export default async function TenantRolesPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenantSlug } = await params;
  const { tenant } = await tenantViewer(tenantSlug, rolesHref(tenantSlug));
  // As on the members page: a failed prefetch shows in the card, and the browser tries again.
  const queryClient = makeQueryClient();
  await queryClient
    .query({ queryKey: rolesQueryKey(tenant.slug), queryFn: () => rolesOf(tenant) })
    .catch((error: unknown) => reportFailure('roles prefetch failed', error));
  return (
    <TeamPage page="roles">
      <HydrationBoundary state={dehydrate(queryClient)}>
        <RolesCard tenantSlug={tenant.slug} />
        <Can all={['access.roles.manage']}>
          <NewRoleCard tenantSlug={tenant.slug} />
        </Can>
      </HydrationBoundary>
    </TeamPage>
  );
}
