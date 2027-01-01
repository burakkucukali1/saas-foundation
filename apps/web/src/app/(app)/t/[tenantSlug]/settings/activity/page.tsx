import { Card, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { recentActivityOf, reportFailure } from '../../../../../../server/tenant-data.ts';
import { SettingsPage } from '../../../../_settings/settings-frame.tsx';
import { settingsTenant } from '../../../../_settings/viewer.ts';
import { ActivityPanel } from './activity-panel.tsx';

/** /t/{slug}/settings/activity: what happened lately, for who may read the audit records. */
export default async function TenantActivityPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenant } = await settingsTenant((await params).tenantSlug, 'activity');
  const [t, records] = await Promise.all([
    getTranslations('tenant.activity'),
    recentActivityOf(tenant).catch(async (error: unknown) => {
      await reportFailure('activity failed', error);
      return undefined;
    }),
  ]);
  return (
    <SettingsPage section="activity">
      {records === 'hidden' ? (
        // No link leads here without the permission; an address typed or kept does.
        <Card>
          <CardHeader>
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('hidden')}</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <ActivityPanel records={records} />
      )}
    </SettingsPage>
  );
}
