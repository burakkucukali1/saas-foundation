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
import type { Entitlements } from '../../../../lib/tenant-schemas.ts';

// The tenant's plan and usage, rendered on the server from the entitlement service's answer
// (docs/adr/0019). Read only: an operator sets the plan, or a subscription bought in the billing
// panel does (docs/adr/0037).

export async function PlanPanel({
  entitlements,
}: {
  /** Undefined when the entitlement service did not answer; the panel says so. */
  readonly entitlements: Entitlements | undefined;
}): Promise<ReactNode> {
  const t = await getTranslations('tenant.plan');
  const format = await getFormatter();
  // Meters are catalog data of the entitlement service: one without a label shows its key.
  const label = (meter: string): string =>
    t.has(`meters.${meter}`) ? t(`meters.${meter}`) : meter;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {entitlements === undefined ? (
          <Alert variant="destructive">{t('loadFailed')}</Alert>
        ) : (
          <>
            <p className="flex items-center gap-2 text-sm">
              {t('current')}{' '}
              <Badge variant="secondary" data-testid="tenant-plan">
                {entitlements.plan.name}
              </Badge>
            </p>
            <section className="flex flex-col gap-1">
              <h3 className="text-sm font-medium">{t('usage')}</h3>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                {entitlements.meters.map(({ meter, used, limit }) => (
                  <div className="contents" key={meter}>
                    <dt>{label(meter)}</dt>
                    <dd data-testid={`tenant-usage-${meter}`}>
                      {limit === null
                        ? t('usedUnlimited', { used: format.number(used) })
                        : t('used', { used: format.number(used), limit: format.number(limit) })}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </>
        )}
      </CardContent>
    </Card>
  );
}
