import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { billingView } from '../../../../../../lib/billing.ts';
import { billingOf, reportFailure } from '../../../../../../server/tenant-data.ts';
import { NothingDestructive } from '../../../../_settings/nothing-destructive.tsx';
import { SettingsPage } from '../../../../_settings/settings-frame.tsx';
import { settingsTenant } from '../../../../_settings/viewer.ts';
import { CancelSubscription } from './cancel-subscription.tsx';

// What ends something of the tenant as a whole. Today that is its subscription (docs/adr/0037);
// deleting a tenant does not exist yet (docs/future-work.md). A role, a member or an invitation is
// deleted in its own list. Whether the user may is the service's decision.
export default async function TenantDangerZonePage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenant } = await settingsTenant((await params).tenantSlug, 'danger-zone');
  const [t, format, billing] = await Promise.all([
    getTranslations('settings.danger'),
    getFormatter(),
    billingOf(tenant).catch(async (error: unknown) => {
      await reportFailure('billing failed', error);
      return 'failed' as const;
    }),
  ]);
  if (billing === 'hidden') {
    return (
      <SettingsPage section="danger-zone">
        <NothingDestructive>{t('denied')}</NothingDestructive>
      </SettingsPage>
    );
  }
  const subscription = billing === 'failed' ? undefined : billingView(billing).current;
  if (billing !== 'failed' && subscription === undefined) {
    return (
      <SettingsPage section="danger-zone">
        <NothingDestructive>{t('tenantEmpty')}</NothingDestructive>
      </SettingsPage>
    );
  }
  return (
    <SettingsPage section="danger-zone">
      <Card className="border-destructive">
        <CardHeader>
          <CardTitle>{t('subscription.title')}</CardTitle>
          <CardDescription>{t('subscription.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          {subscription === undefined ? (
            <Alert variant="destructive">{t('subscription.loadFailed')}</Alert>
          ) : subscription.cancelAtPeriodEnd ? (
            <p className="text-sm" data-testid="subscription-ending">
              {subscription.periodEnd === undefined
                ? t('subscription.ending')
                : t('subscription.endingOn', {
                    date: format.dateTime(subscription.periodEnd, { dateStyle: 'long' }),
                  })}
            </p>
          ) : (
            <CancelSubscription tenantSlug={tenant.slug} tenantName={tenant.name} />
          )}
        </CardContent>
      </Card>
    </SettingsPage>
  );
}
