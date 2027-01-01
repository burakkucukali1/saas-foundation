import {
  Alert,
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
import { HistoryIcon } from 'lucide-react';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { activityDetail, activityKey } from '../../../../../../lib/activity.ts';
import type { AuditRecords } from '../../../../../../lib/tenant-schemas.ts';

// The tenant's latest audit records, rendered on the server from the audit service's answer
// (docs/adr/0020). Read only: audit records are never changed or removed.

export async function ActivityPanel({
  records,
}: {
  /** Undefined when the audit service did not answer; the panel says so. */
  readonly records: AuditRecords | undefined;
}): Promise<ReactNode> {
  const t = await getTranslations('tenant.activity');
  const locale = await getLocale();
  const format = await getFormatter();
  // Event types belong to the services: one without a label shows its own name.
  const label = (type: string): string => {
    const key = `events.${activityKey(type)}`;
    return t.has(key) ? t(key) : type;
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {records === undefined ? (
          <Alert variant="destructive">{t('loadFailed')}</Alert>
        ) : records.items.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia>
                <HistoryIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyDescription>{t('empty')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ol className="flex flex-col gap-2 text-sm" data-testid="tenant-activity">
            {records.items.map((record) => {
              const detail = activityDetail(record, locale);
              return (
                <li className="flex flex-col" key={record.id} data-event-type={record.type}>
                  <span className="font-medium">{label(record.type)}</span>
                  <span className="text-muted-foreground">
                    <time dateTime={record.occurredAt}>
                      {format.dateTime(new Date(record.occurredAt), {
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        timeZoneName: 'short',
                      })}
                    </time>
                    {detail === undefined ? null : <> · {detail}</>}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
