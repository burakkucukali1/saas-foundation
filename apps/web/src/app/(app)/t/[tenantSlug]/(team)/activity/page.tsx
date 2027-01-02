import { getTranslations } from 'next-intl/server';
import { Suspense, type ReactNode } from 'react';
import { activityHref } from '../../../../../../lib/navigation.ts';
import type { Tenant } from '../../../../../../lib/tenant-schemas.ts';
import {
  memberNamesOf,
  recentActivityOf,
  reportFailure,
  rolesOf,
} from '../../../../../../server/tenant-data.ts';
import { tenantViewer } from '../../viewer.ts';
import { TeamPage } from '../team-page.tsx';
import { ActivityCard, ActivityPanel } from './activity-panel.tsx';

/** The latest activities, or why there are none to see. */
async function LatestActivity({ tenant }: { readonly tenant: Tenant }): Promise<ReactNode> {
  const answer = await Promise.all([
    recentActivityOf(tenant),
    memberNamesOf(tenant),
    // Only for the name of the role an invitation offers: without it the sentence says less.
    rolesOf(tenant).catch(async (error: unknown) => {
      await reportFailure('activity roles failed', error);
      return undefined;
    }),
  ]).catch(async (error: unknown) => {
    await reportFailure('activity failed', error);
    return undefined;
  });
  const [records, names, roles] = answer ?? [undefined, new Map<string, string>(), undefined];
  if (records === 'hidden') {
    // No link leads here without the permission; an address typed or kept does.
    const t = await getTranslations('tenant.activity');
    return <p className="text-sm text-muted-foreground">{t('hidden')}</p>;
  }
  return <ActivityPanel records={records} names={names} roles={roles} now={new Date()} />;
}

/** /t/{slug}/activity: what happened lately, for who may read the audit records. */
export default async function TenantActivityPage({
  params,
}: {
  readonly params: Promise<{ tenantSlug: string }>;
}): Promise<ReactNode> {
  const { tenantSlug } = await params;
  const { tenant } = await tenantViewer(tenantSlug, activityHref(tenantSlug));
  const t = await getTranslations('tenant.activity');
  return (
    <TeamPage page="activity">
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
    </TeamPage>
  );
}
