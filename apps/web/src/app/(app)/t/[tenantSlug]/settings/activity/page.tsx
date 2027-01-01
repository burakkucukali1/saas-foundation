import { getTranslations } from 'next-intl/server';
import { Suspense, type ReactNode } from 'react';
import type { Tenant } from '../../../../../../lib/tenant-schemas.ts';
import {
  memberNamesOf,
  recentActivityOf,
  reportFailure,
} from '../../../../../../server/tenant-data.ts';
import { SettingsPage } from '../../../../_settings/settings-frame.tsx';
import { settingsTenant } from '../../../../_settings/viewer.ts';
import { ActivityCard, ActivityPanel } from './activity-panel.tsx';

/** The latest activities, or why there are none to see. */
async function LatestActivity({ tenant }: { readonly tenant: Tenant }): Promise<ReactNode> {
  const answer = await Promise.all([recentActivityOf(tenant), memberNamesOf(tenant)]).catch(
    async (error: unknown) => {
      await reportFailure('activity failed', error);
      return undefined;
    },
  );
  const [records, names] = answer ?? [undefined, new Map<string, string>()];
  if (records === 'hidden') {
    // No link leads here without the permission; an address typed or kept does.
    const t = await getTranslations('tenant.activity');
    return <p className="text-sm text-muted-foreground">{t('hidden')}</p>;
  }
  return <ActivityPanel records={records} names={names} now={new Date()} />;
}

/** /t/{slug}/settings/activity: what happened lately, for who may read the audit records. */
export default async function TenantActivityPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenant } = await settingsTenant((await params).tenantSlug, 'activity');
  const t = await getTranslations('tenant.activity');
  return (
    <SettingsPage section="activity">
      <ActivityCard>
        <Suspense
          fallback={
            <p role="status" className="text-sm text-muted-foreground">
              {t('loading')}
            </p>
          }
        >
          <LatestActivity tenant={tenant} />
        </Suspense>
      </ActivityCard>
    </SettingsPage>
  );
}
