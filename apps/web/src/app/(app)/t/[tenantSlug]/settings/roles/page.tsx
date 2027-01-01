import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { makeQueryClient } from '@workspace/web-core';
import type { ReactNode } from 'react';
import { rolesQueryKey } from '../../../../../../lib/tenant-schemas.ts';
import { reportFailure, rolesOf } from '../../../../../../server/tenant-data.ts';
import { Can } from '../../../../../_shell/permissions.tsx';
import { SettingsPage } from '../../../../_settings/settings-frame.tsx';
import { settingsTenant } from '../../../../_settings/viewer.ts';
import { NewRoleCard } from './new-role-card.tsx';
import { RolesCard } from './roles-card.tsx';

/** /t/{slug}/settings/roles: the roles, and for who may manage them a new one (docs/adr/0058). */
export default async function TenantRolesPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenant } = await settingsTenant((await params).tenantSlug, 'roles');
  // As on the members page: a failed prefetch shows in the card, and the browser tries again.
  const queryClient = makeQueryClient();
  await queryClient
    .query({ queryKey: rolesQueryKey(tenant.slug), queryFn: () => rolesOf(tenant) })
    .catch((error: unknown) => reportFailure('roles prefetch failed', error));
  return (
    <SettingsPage section="roles">
      <HydrationBoundary state={dehydrate(queryClient)}>
        <RolesCard tenantSlug={tenant.slug} />
        <Can all={['access.roles.manage']}>
          <NewRoleCard tenantSlug={tenant.slug} />
        </Can>
      </HydrationBoundary>
    </SettingsPage>
  );
}
