import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { makeQueryClient } from '@workspace/web-core';
import type { ReactNode } from 'react';
import { membersQueryKey, rolesQueryKey } from '../../../../../../lib/tenant-schemas.ts';
import { membersOf, reportFailure, rolesOf } from '../../../../../../server/tenant-data.ts';
import { SettingsPage } from '../../../../_settings/settings-frame.tsx';
import { settingsTenant } from '../../../../_settings/viewer.ts';
import { MembersPanel } from './members-panel.tsx';

/** /t/{slug}/settings/members: who belongs to the workspace, and who is invited (docs/adr/0058). */
export default async function TenantMembersPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { user, tenant } = await settingsTenant((await params).tenantSlug, 'members');
  // A query client of this request only; the browser picks the data up through HydrationBoundary.
  // A failed prefetch is not an error page: the card shows it, and the browser tries again.
  const queryClient = makeQueryClient();
  await Promise.all([
    queryClient
      .query({ queryKey: membersQueryKey(tenant.slug), queryFn: () => membersOf(tenant) })
      .catch((error: unknown) => reportFailure('members prefetch failed', error)),
    queryClient
      .query({ queryKey: rolesQueryKey(tenant.slug), queryFn: () => rolesOf(tenant) })
      .catch((error: unknown) => reportFailure('roles prefetch failed', error)),
  ]);
  return (
    <SettingsPage section="members">
      <HydrationBoundary state={dehydrate(queryClient)}>
        <MembersPanel tenantSlug={tenant.slug} you={user.subject} />
      </HydrationBoundary>
    </SettingsPage>
  );
}
