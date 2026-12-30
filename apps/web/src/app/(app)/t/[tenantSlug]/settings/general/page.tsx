import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { panelState } from '../../../../../../lib/panel.ts';
import { settingsHref } from '../../../../../../lib/settings.ts';
import { emailSubscriptionOf, reportFailure } from '../../../../../../server/tenant-data.ts';
import { AppearanceCard } from '../../../../_settings/appearance-card.tsx';
import { SettingsPage } from '../../../../_settings/settings-frame.tsx';
import { settingsTenant } from '../../../../_settings/viewer.ts';
import { EmailSubscriptionSwitch } from './email-subscription-switch.tsx';

export default async function TenantGeneralPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenant } = await settingsTenant((await params).tenantSlug, 'general');
  const [t, email, answer] = await Promise.all([
    getTranslations('settings.tenant'),
    getTranslations('tenant.notifications.email'),
    // Without an answer the card says so; the rest of the page still works.
    emailSubscriptionOf(tenant).catch(async (error: unknown) => {
      await reportFailure('email subscription failed', error);
      return 'failed' as const;
    }),
  ]);
  const subscription = panelState(answer);
  return (
    <SettingsPage section="general">
      <Card>
        <CardHeader>
          <CardTitle>{t('title')}</CardTitle>
          <CardDescription>{t('description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="flex flex-col gap-3 text-sm">
            <div>
              <dt className="font-medium">{t('name')}</dt>
              <dd className="break-words" data-testid="settings-tenant-name">
                {tenant.name}
              </dd>
            </div>
            <div>
              <dt className="font-medium">{t('slug')}</dt>
              <dd>
                <code className="break-all">{tenant.slug}</code>
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
      <AppearanceCard returnTo={settingsHref({ tenantSlug: tenant.slug }, 'general')} />
      {subscription.show && (
        <Card>
          <CardHeader>
            <CardTitle>{email('title')}</CardTitle>
            <CardDescription>{email('description')}</CardDescription>
          </CardHeader>
          <CardContent>
            {subscription.data === undefined ? (
              <Alert variant="destructive">{email('loadFailed')}</Alert>
            ) : (
              <EmailSubscriptionSwitch tenantSlug={tenant.slug} initial={subscription.data} />
            )}
          </CardContent>
        </Card>
      )}
    </SettingsPage>
  );
}
