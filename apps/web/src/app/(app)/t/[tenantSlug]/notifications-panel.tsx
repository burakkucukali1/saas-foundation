import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@workspace/ui';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { notificationText } from '../../../../lib/notification.ts';
import type { NotificationPanelData } from '../../../../server/tenant-data.ts';
import { EmailSubscriptionSwitch } from './email-subscription-switch.tsx';

// The tenant's latest notifications, rendered on the server from the notification service's answer,
// and the user's choice to get them by email (docs/adr/0021).

export async function NotificationsPanel({
  tenantSlug,
  data,
}: {
  readonly tenantSlug: string;
  /** Undefined when the notification service did not answer; the panel says so. */
  readonly data: NotificationPanelData | undefined;
}): Promise<ReactNode> {
  const t = await getTranslations('tenant.notifications');
  const format = await getFormatter();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {data === undefined ? (
          <Alert variant="destructive">{t('loadFailed')}</Alert>
        ) : (
          <>
            {data.notifications.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('empty')}</p>
            ) : (
              <ol className="flex flex-col gap-2 text-sm" data-testid="tenant-notifications">
                {data.notifications.items.map((notification) => {
                  const text = notificationText(notification);
                  return (
                    <li
                      className="flex flex-col"
                      key={notification.id}
                      data-kind={notification.kind}
                    >
                      <span className="font-medium">{t(text.key, text.values)}</span>
                      <span className="text-muted-foreground">
                        <time dateTime={notification.occurredAt}>
                          {format.dateTime(new Date(notification.occurredAt), {
                            year: 'numeric',
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                            timeZoneName: 'short',
                          })}
                        </time>
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
            <EmailSubscriptionSwitch tenantSlug={tenantSlug} initial={data.subscription} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
