import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { Card, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { makeQueryClient } from '@workspace/web-core';
import { TenantSwitcher } from '@workspace/web-core/tenant-switcher';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { panelState } from '../../../../lib/panel.ts';
import { membersQueryKey, rolesQueryKey } from '../../../../lib/tenant-schemas.ts';
import { currentUser } from '../../../../server/session.ts';
import {
  billingOf,
  entitlementsOf,
  membersOf,
  myTenants,
  notificationsOf,
  recentActivityOf,
  reportFailure,
  rolesOf,
  tenantBySlug,
} from '../../../../server/tenant-data.ts';
import { ActivityPanel } from './activity-panel.tsx';
import { BillingPanel } from './billing-panel.tsx';
import { MembersPanel } from './members-panel.tsx';
import { NotificationsPanel } from './notifications-panel.tsx';
import { PlanPanel } from './plan-panel.tsx';
import { RolesPanel } from './roles-panel.tsx';

// A tenant's page: /t/{tenantSlug}. The tenancy service resolves the slug and checks the membership;
// a tenant the user is not a member of is "not found", whether it exists or not (docs/adr/0010).
export default async function TenantPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenantSlug } = await params;
  const user = await currentUser();
  if (user === undefined)
    redirect(`/auth/login?returnTo=${encodeURIComponent(`/t/${tenantSlug}`)}`);
  const tenant = await tenantBySlug(tenantSlug);
  if (tenant === undefined) notFound();

  // A query client of this request only; the browser picks the data up through HydrationBoundary.
  // A failed prefetch is not an error page: the panel shows it, and the browser tries again.
  const queryClient = makeQueryClient();
  const [tenants, t, , entitlements, activity, notifications, members, billing] = await Promise.all(
    [
      myTenants(),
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
      // Only users who may see the members get the panel (tenancy.members.read and
      // access.assignments.read); a failed prefetch shows in the panel, which tries again.
      membersOf(tenant).catch(async (error: unknown) => {
        await reportFailure('members failed', error);
        return 'failed' as const;
      }),
      billingOf(tenant).catch(async (error: unknown) => {
        await reportFailure('billing failed', error);
        return 'failed' as const;
      }),
    ],
  );
  if (members !== 'hidden' && members !== 'failed') {
    queryClient.setQueryData(membersQueryKey(tenant.slug), members);
  }

  const plan = panelState(entitlements);
  const recent = panelState(activity);
  const notified = panelState(notifications);
  const subscription = panelState(billing);
  return (
    <main className="flex flex-col gap-6">
      <header className="flex flex-col gap-4">
        <TenantSwitcher
          tenants={tenants.map(({ slug, name }) => ({ slug, name }))}
          current={tenant.slug}
          label={t('switcher')}
          basePath="/t"
        />
        <h1 className="text-xl font-semibold" data-testid="tenant-name">
          {tenant.name}
        </h1>
      </header>
      {plan.show && <PlanPanel entitlements={plan.data} />}
      {subscription.show && <BillingPanel tenantSlug={tenant.slug} billing={subscription.data} />}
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
          <MembersPanel tenantSlug={tenant.slug} you={user.subject} />
        )}
      </HydrationBoundary>
      {notified.show && (
        <NotificationsPanel tenantSlug={tenant.slug} notifications={notified.data} />
      )}
      {recent.show && <ActivityPanel records={recent.data} />}
    </main>
  );
}
