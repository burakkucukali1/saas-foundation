import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { Card, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { makeQueryClient } from '@workspace/web-core';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { tenantHref } from '../../../../lib/navigation.ts';
import { panelState } from '../../../../lib/panel.ts';
import { membersQueryKey, rolesQueryKey } from '../../../../lib/tenant-schemas.ts';
import {
  entitlementsOf,
  membersOf,
  notificationsOf,
  permissionsOf,
  recentActivityOf,
  reportFailure,
  rolesOf,
} from '../../../../server/tenant-data.ts';
import { PageHeader } from '../../../_shell/page-header.tsx';
import { ActivityPanel } from './activity-panel.tsx';
import { MembersPanel } from './members-panel.tsx';
import { NotificationsPanel } from './notifications-panel.tsx';
import { PlanPanel } from './plan-panel.tsx';
import { RolesPanel } from './roles-panel.tsx';
import { tenantViewer } from './viewer.ts';

// A tenant's overview: /t/{tenantSlug}. Its projects, billing and settings are pages below it
// (docs/adr/0050, 0051).
export default async function TenantPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenantSlug } = await params;
  const { user, tenant } = await tenantViewer(tenantSlug, tenantHref(tenantSlug));

  // A query client of this request only; the browser picks the data up through HydrationBoundary.
  // A failed prefetch is not an error page: the panel shows it, and the browser tries again.
  const queryClient = makeQueryClient();
  const [t, , entitlements, activity, notifications, members, permissions] = await Promise.all([
    getTranslations('tenant'),
    queryClient
      .query({ queryKey: rolesQueryKey(tenant.slug), queryFn: () => rolesOf(tenant) })
      .catch((error: unknown) => reportFailure('roles prefetch failed', error)),
    // Without an answer the panel says so; the rest of the page still works.
    entitlementsOf(tenant).catch(async (error: unknown) => {
      await reportFailure('entitlements failed', error);
      return 'failed' as const;
    }),
    recentActivityOf(tenant).catch(async (error: unknown) => {
      await reportFailure('activity failed', error);
      return 'failed' as const;
    }),
    notificationsOf(tenant).catch(async (error: unknown) => {
      await reportFailure('notifications failed', error);
      return 'failed' as const;
    }),
    // Every member may see them (docs/adr/0057); a failed prefetch shows in the panel, which tries
    // again.
    membersOf(tenant).catch(async (error: unknown) => {
      await reportFailure('members failed', error);
      return 'failed' as const;
    }),
    // Without an answer the page shows nothing that needs a permission.
    permissionsOf(tenant).catch(async (error: unknown): Promise<ReadonlySet<string>> => {
      await reportFailure('permissions failed', error);
      return new Set();
    }),
  ]);
  if (members !== 'hidden' && members !== 'failed') {
    queryClient.setQueryData(membersQueryKey(tenant.slug), members);
  }

  const plan = panelState(entitlements);
  const recent = panelState(activity);
  const notified = panelState(notifications);
  return (
    <main className="flex flex-col gap-6">
      <PageHeader title={tenant.name} description={t('description')} testId="tenant-name" />
      {plan.show && <PlanPanel entitlements={plan.data} />}
      <HydrationBoundary state={dehydrate(queryClient)}>
        <RolesPanel tenantSlug={tenant.slug} />
        {members === 'hidden' ? (
          // The sidebar links here (#members) for every member: say why there is nothing to see.
          <Card id="members">
            <CardHeader>
              <CardTitle>{t('members.title')}</CardTitle>
              <CardDescription>{t('members.hidden')}</CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <MembersPanel
            tenantSlug={tenant.slug}
            you={user.subject}
            mayManage={permissions.has('tenancy.members.manage')}
          />
        )}
      </HydrationBoundary>
      {notified.show && (
        <NotificationsPanel tenantSlug={tenant.slug} notifications={notified.data} />
      )}
      {recent.show && <ActivityPanel records={recent.data} />}
    </main>
  );
}
