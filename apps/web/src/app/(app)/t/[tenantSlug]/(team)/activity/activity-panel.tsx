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
import { recentActivities, type Activity } from '../../../../../../lib/activity.ts';
import { knownRoleName } from '../../../../../../lib/member-form.ts';
import type { AuditRecords, Roles } from '../../../../../../lib/tenant-schemas.ts';

// The tenant's latest activities, rendered on the server from the audit service's answer
// (docs/adr/0020, 0061). Read only: audit records are never changed or removed.

/** The members' names by their subject; undefined for one whose name is not known. */
export type MemberNames = ReadonlyMap<string, string | undefined>;

/** The card of the page, around the list or what is said in its place. */
export async function ActivityCard({
  children,
}: {
  readonly children: ReactNode;
}): Promise<ReactNode> {
  const t = await getTranslations('tenant.activity');
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** Says an activity in the reader's language: who did what. */
async function sentences(
  names: MemberNames,
  roles: Roles | undefined,
): Promise<(activity: Activity) => string> {
  const t = await getTranslations('tenant.activity');
  const locale = await getLocale();
  const meters = await getTranslations('tenant.plan.meters');
  const actorName = (subject: string | undefined): string => {
    if (subject === undefined) return t('people.someone');
    if (!names.has(subject)) return t('people.former');
    return names.get(subject) ?? t('people.member');
  };
  return ({ sentence, actor, member, values = {}, forOneItem, offered }) => {
    const said: Record<string, string> = { ...values, actor: actorName(actor) };
    if (forOneItem) said['role'] = t('roleForOneItem', { role: values['role'] ?? '' });
    // By its name now. A role deleted since goes unnamed: the record has only its id.
    const role = offered === undefined ? undefined : knownRoleName(offered, roles, locale);
    if (role !== undefined) return t(`sentences.${sentence}-as`, { ...said, role });
    const meter = values['meter'];
    if (member === undefined && meter === undefined) return t(`sentences.${sentence}`, said);
    // What it is about: a member who left, or a limit this app has no words for, goes unnamed. The
    // reader never sees an id or a code.
    const name = member === undefined ? undefined : names.get(member);
    const limit = meter !== undefined && meters.has(meter) ? meters(meter) : undefined;
    if (name === undefined && limit === undefined) return t(`sentences.${sentence}-unnamed`, said);
    return t(`sentences.${sentence}`, { ...said, member: name ?? '', meter: limit ?? '' });
  };
}

export async function ActivityPanel({
  records,
  names,
  roles,
  now,
}: {
  /** Undefined when the audit service did not answer; the panel says so. */
  readonly records: AuditRecords | undefined;
  readonly names: MemberNames;
  readonly roles: Roles | undefined;
  readonly now: Date;
}): Promise<ReactNode> {
  const t = await getTranslations('tenant.activity');
  const format = await getFormatter();
  const say = await sentences(names, roles);
  if (records === undefined) return <Alert variant="destructive">{t('loadFailed')}</Alert>;
  const activities = recentActivities(records.items, await getLocale());
  if (activities.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia>
            <HistoryIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyDescription>{t('empty')}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ol className="flex flex-col gap-4 text-sm" data-testid="tenant-activity">
      {activities.map((activity) => {
        const at = new Date(activity.occurredAt);
        return (
          <li className="flex flex-col gap-1" key={activity.id} data-event-type={activity.type}>
            <span className="font-medium break-words">{say(activity)}</span>
            <span className="text-muted-foreground">
              {/* A publisher's clock can be a little ahead: nothing happened in the future. */}
              {format.relativeTime(at < now ? at : now, now)}
              {' · '}
              <time dateTime={activity.occurredAt}>
                {format.dateTime(at, {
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
  );
}
