import { Card, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { billingHref } from '../../../../../lib/navigation.ts';
import { panelState } from '../../../../../lib/panel.ts';
import { billingOf, entitlementsOf, reportFailure } from '../../../../../server/tenant-data.ts';
import { PlanPanel } from '../plan-panel.tsx';
import { tenantViewer } from '../viewer.ts';
import { BillingPanel } from './billing-panel.tsx';

// A tenant's plan and subscription (docs/adr/0037, 0051). The payment provider's pages send the
// browser back here.
export default async function BillingPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenantSlug } = await params;
  const { tenant } = await tenantViewer(tenantSlug, billingHref(tenantSlug));
  // Without an answer the panel says so; the rest of the page still works.
  const [t, entitlements, billing] = await Promise.all([
    getTranslations('billingPage'),
    entitlementsOf(tenant).catch(async (error: unknown) => {
      await reportFailure('entitlements failed', error);
      return 'failed' as const;
    }),
    billingOf(tenant).catch(async (error: unknown) => {
      await reportFailure('billing failed', error);
      return 'failed' as const;
    }),
  ]);
  const plan = panelState(entitlements);
  const subscription = panelState(billing);
  return (
    <main className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('description', { tenant: tenant.name })}</p>
      </header>
      {plan.show && <PlanPanel entitlements={plan.data} />}
      {subscription.show && <BillingPanel tenantSlug={tenant.slug} billing={subscription.data} />}
      {!plan.show && !subscription.show && (
        <Card data-testid="billing-hidden">
          <CardHeader>
            <CardTitle>{t('hiddenTitle')}</CardTitle>
            <CardDescription>{t('hidden')}</CardDescription>
          </CardHeader>
        </Card>
      )}
    </main>
  );
}
