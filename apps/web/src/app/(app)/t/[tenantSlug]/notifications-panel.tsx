import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from '@workspace/ui';
import { BellIcon } from 'lucide-react';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { notificationText } from '../../../../lib/notification.ts';
import { settingsHref } from '../../../../lib/settings.ts';
import type { Notifications } from '../../../../lib/tenant-schemas.ts';

// The tenant's latest notifications, rendered on the server from the notification service's answer,
// (docs/adr/0021). The user's choice to get them by email is in the settings (docs/adr/0050).

export async function NotificationsPanel({
  tenantSlug,
  notifications,
}: {
  readonly tenantSlug: string;
  /** Undefined when the notification service did not answer; the panel says so. */
  readonly notifications: Notifications | undefined;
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
        {notifications === undefined ? (
          <Alert variant="destructive">{t('loadFailed')}</Alert>
        ) : (
          <>
            {notifications.items.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia>
                    <BellIcon aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyDescription>{t('empty')}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ol className="flex flex-col gap-2 text-sm" data-testid="tenant-notifications">
                {notifications.items.map((notification) => {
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
            <Button asChild variant="link" className="self-start px-0">
              <Link href={settingsHref({ tenantSlug }, 'general')}>{t('toSettings')}</Link>
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
