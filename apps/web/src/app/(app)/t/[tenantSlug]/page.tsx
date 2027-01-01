import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { tenantHref } from '../../../../lib/navigation.ts';
import { panelState } from '../../../../lib/panel.ts';
import { entitlementsOf, notificationsOf, reportFailure } from '../../../../server/tenant-data.ts';
import { PageHeader } from '../../../_shell/page-header.tsx';
import { NotificationsPanel } from './notifications-panel.tsx';
import { PlanPanel } from './plan-panel.tsx';
import { tenantViewer } from './viewer.ts';

// A tenant's overview: /t/{tenantSlug}. Its projects, billing and settings are pages below it
// (docs/adr/0050, 0051), and its members, roles and activity are pages of the settings
// (docs/adr/0058).
export default async function TenantPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenantSlug } = await params;
  const { tenant } = await tenantViewer(tenantSlug, tenantHref(tenantSlug));
  const [t, entitlements, notifications] = await Promise.all([
    getTranslations('tenant'),
    // Without an answer the panel says so; the rest of the page still works.
    entitlementsOf(tenant).catch(async (error: unknown) => {
      await reportFailure('entitlements failed', error);
      return 'failed' as const;
    }),
    notificationsOf(tenant).catch(async (error: unknown) => {
      await reportFailure('notifications failed', error);
      return 'failed' as const;
    }),
  ]);
  const plan = panelState(entitlements);
  const notified = panelState(notifications);
  return (
    <main className="flex flex-col gap-6">
      <PageHeader title={tenant.name} description={t('description')} testId="tenant-name" />
      {plan.show && <PlanPanel entitlements={plan.data} />}
      {notified.show && (
        <NotificationsPanel tenantSlug={tenant.slug} notifications={notified.data} />
      )}
    </main>
  );
}
