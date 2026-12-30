import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@workspace/ui';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { billingView } from '../../../../../lib/billing.ts';
import type { Billing } from '../../../../../lib/tenant-schemas.ts';
import { BillingActions } from './billing-actions.tsx';

// The tenant's subscription, rendered on the server from the billing service's answer
// (docs/adr/0037). Buying and managing happen on the payment provider's hosted pages; the plan and
// its limits change when the billing service reports the subscription to the entitlement service.

/** What needs attention stands out; a status this app does not know is shown quietly. */
function statusVariant(status: string): 'default' | 'destructive' | 'secondary' {
  if (status === 'active') return 'default';
  return status === 'past-due' ? 'destructive' : 'secondary';
}

export async function BillingPanel({
  tenantSlug,
  billing,
}: {
  readonly tenantSlug: string;
  /** Undefined when the billing service did not answer; the panel says so. */
  readonly billing: Billing | undefined;
}): Promise<ReactNode> {
  const t = await getTranslations('tenant.billing');
  const format = await getFormatter();
  const view = billing === undefined ? undefined : billingView(billing);
  const status = (key: string): string => (t.has(`status.${key}`) ? t(`status.${key}`) : key);
  return (
    <Card id="billing">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {view === undefined ? (
          <Alert variant="destructive">{t('loadFailed')}</Alert>
        ) : (
          <>
            {view.current === undefined ? (
              <p className="text-sm" data-testid="billing-subscription">
                {t('none')}
              </p>
            ) : (
              <div className="flex flex-col gap-1 text-sm">
                <p className="flex items-center gap-2" data-testid="billing-subscription">
                  {t('subscribed', { plan: view.current.planName ?? t('unknownPlan') })}
                  <Badge variant={statusVariant(view.current.status)} data-testid="billing-status">
                    {status(view.current.status)}
                  </Badge>
                </p>
                {view.current.periodEnd !== undefined && (
                  <p data-testid="billing-renewal">
                    {t(view.current.cancelAtPeriodEnd ? 'ends' : 'renews', {
                      date: format.dateTime(view.current.periodEnd, { dateStyle: 'long' }),
                    })}
                  </p>
                )}
              </div>
            )}
            {view.configured ? (
              <BillingActions
                tenantSlug={tenantSlug}
                buyable={view.buyable}
                current={
                  view.current === undefined
                    ? undefined
                    : { cancelAtPeriodEnd: view.current.cancelAtPeriodEnd }
                }
              />
            ) : (
              <p className="text-sm">{t('notConfigured')}</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
