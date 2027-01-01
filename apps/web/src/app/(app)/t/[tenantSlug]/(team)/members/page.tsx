import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { makeQueryClient } from '@workspace/web-core';
import type { ReactNode } from 'react';
import { membersHref } from '../../../../../../lib/navigation.ts';
import { membersQueryKey, rolesQueryKey } from '../../../../../../lib/tenant-schemas.ts';
import { membersOf, reportFailure, rolesOf } from '../../../../../../server/tenant-data.ts';
import { tenantViewer } from '../../viewer.ts';
import { TeamPage } from '../team-page.tsx';
import { MembersPanel } from './members-panel.tsx';

/** /t/{slug}/members: who belongs to the workspace, and who is invited (docs/adr/0058). */
export default async function TenantMembersPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenantSlug } = await params;
  const { user, tenant } = await tenantViewer(tenantSlug, membersHref(tenantSlug));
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
    <TeamPage page="members">
      <HydrationBoundary state={dehydrate(queryClient)}>
        <MembersPanel tenantSlug={tenant.slug} you={user.subject} />
      </HydrationBoundary>
    </TeamPage>
  );
}
