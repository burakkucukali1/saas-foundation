import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ACCESS_EVENTS,
  ACCESS_EVENTS_V2,
  BILLING_EVENTS,
  ENTITLEMENT_EVENTS,
  TENANCY_EVENTS,
} from '@workspace/contracts';
import { createFormatter, createTranslator, type AbstractIntlMessages } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activityOf } from '../src/lib/activity.ts';
import type { AuditRecord, Roles } from '../src/lib/tenant-schemas.ts';
import { named, OWNER, roleOf } from './support/roles.ts';

// The activity panel with the real messages; next-intl's server helpers stand in for the request's
// locale and time zone, as src/i18n/request.ts sets them.

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messagesOf(locale: string): AbstractIntlMessages {
  const file = path.join(import.meta.dirname, '..', 'messages', `${locale}.json`);
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!isMessages(parsed)) throw new Error(`${file} is not an object`);
  return parsed;
}

const reader = vi.hoisted(() => ({ locale: 'en' }));
/** A missing text or value is an error here, not a key on the page. */
const onError = (error: Error): never => {
  throw error;
};
vi.mock('next-intl/server', () => ({
  getLocale: () => Promise.resolve(reader.locale),
  getTranslations: (namespace: string) =>
    Promise.resolve(
      createTranslator({
        locale: reader.locale,
        messages: messagesOf(reader.locale),
        namespace,
        timeZone: 'UTC',
        onError,
      }),
    ),
  getFormatter: () =>
    Promise.resolve(createFormatter({ locale: reader.locale, timeZone: 'UTC', onError })),
}));

const { ActivityPanel } =
  await import('../src/app/(app)/t/[tenantSlug]/(team)/activity/activity-panel.tsx');

const ALICE = 'user-a';
const BOB = 'user-b';
const NAMELESS = 'user-c';
const GONE = 'user-d';
const NAMES = new Map([
  [ALICE, 'Alice Example'],
  [BOB, 'bob@example.test'],
  [NAMELESS, undefined],
]);
const EDITORS = '0c000000-0000-4000-8000-000000000001';
const ROLES: Roles = {
  systemRoles: [OWNER],
  items: [{ ...roleOf(EDITORS, 'editors'), names: named('Editors') }],
  permissions: [],
};
const NOW = new Date('2026-12-15T12:00:00.000Z');
const READERS = { name: 'readers-1', names: { en: 'Readers', de: 'Leser', tr: 'Okurlar' } };

function record(
  type: string,
  payload: Record<string, unknown> = {},
  subject?: string,
  occurredAt = '2026-12-15T10:00:00.000Z',
): AuditRecord {
  return {
    id: `${type} ${occurredAt}`,
    type,
    ...(subject === undefined ? {} : { subject }),
    occurredAt,
    payload,
  };
}

async function render(items: readonly AuditRecord[] | undefined): Promise<string> {
  const records = items === undefined ? undefined : { items: [...items] };
  return renderToStaticMarkup(
    await ActivityPanel({ records, names: NAMES, roles: ROLES, now: NOW }),
  );
}

/** The sentence of a record, as the page shows it. */
async function sentence(given: AuditRecord): Promise<string | undefined> {
  return /<li[^>]*><span[^>]*>([^<]*)<\/span>/.exec(await render([given]))?.[1];
}

const given = (by: string, to: string): AuditRecord =>
  record('access.assignments.changed.v2', {
    change: 'given',
    subject: to,
    role: { key: READERS.name, names: READERS.names },
    changedBy: by,
  });

beforeEach(() => {
  reader.locale = 'en';
});

describe('the activity panel', () => {
  it('lists who did what, how long ago and when, in the order of the records', async () => {
    const html = await render([
      record(
        'access.role.changed.v2',
        { change: 'created', after: READERS, changedBy: ALICE },
        undefined,
        '2026-12-15T11:30:00.000Z',
      ),
      record('tenancy.member.added.v1', {}, BOB),
    ]);
    expect(html).toContain('data-testid="tenant-activity"');
    expect(html).toContain('Alice Example created the role Readers.');
    expect(html).toContain('30 minutes ago');
    expect(html).toContain('dateTime="2026-12-15T11:30:00.000Z"');
    expect(html).toContain('Dec 15, 2026, 11:30 AM UTC');
    expect(html).toContain('2 hours ago');
    expect(html.indexOf('created the role')).toBeLessThan(
      html.indexOf('bob@example.test joined the workspace.'),
    );
  });

  it('says it in the language of the reader, with the name of the role in it', async () => {
    reader.locale = 'de';
    const german = await render([given(ALICE, BOB)]);
    expect(german).toContain('Alice Example hat bob@example.test die Rolle Leser gegeben.');
    expect(german).toContain('vor 2 Stunden');
    expect(german).toContain('15. Dez. 2026, 10:00 UTC');
    reader.locale = 'tr';
    const turkish = await render([given(ALICE, BOB)]);
    expect(turkish).toContain('Alice Example, bob@example.test kişisine Okurlar rolünü verdi.');
    expect(turkish).toContain('2 saat önce');
    expect(turkish).toContain('15 Ara 2026 10:00 UTC');
  });

  it.each([
    ['en', 'Alice Example gave bob@example.test the role Readers (for one item only).'],
    ['de', 'Alice Example hat bob@example.test die Rolle Leser (nur für einen Eintrag) gegeben.'],
    [
      'tr',
      'Alice Example, bob@example.test kişisine Okurlar (yalnızca bir öğe için) rolünü verdi.',
    ],
  ])('says in %s that a role is for one item only, without its id', async (locale, text) => {
    reader.locale = locale;
    const { payload } = given(ALICE, BOB);
    const resource = { type: 'item', id: '7' };
    expect(await sentence(record('access.assignments.changed.v2', { ...payload, resource }))).toBe(
      text,
    );
  });

  it('speaks of people whose name is not known, without their id', async () => {
    expect(await sentence(given(ALICE, GONE))).toBe(
      'Alice Example gave a member the role Readers.',
    );
    expect(await sentence(given(NAMELESS, BOB))).toBe(
      'A member gave bob@example.test the role Readers.',
    );
    expect(await sentence(given(GONE, BOB))).toBe(
      'A former member gave bob@example.test the role Readers.',
    );
    expect(await sentence(record('tenancy.member.removed.v1', {}, GONE))).toBe(
      'Someone removed a member from the workspace.',
    );
  });

  it('names the role an invitation offers, and none that is gone', async () => {
    const invited = (roleId: string): AuditRecord =>
      record('tenancy.invitation.created.v1', {
        invitedBy: ALICE,
        role: { kind: 'tenant', roleId },
      });
    expect(await sentence(invited(EDITORS))).toBe(
      'Alice Example invited someone in the role Editors.',
    );
    expect(await sentence(invited('0c000000-0000-4000-8000-000000000002'))).toBe(
      'Alice Example invited someone.',
    );
  });

  it.each([
    ['en', 'Alice Example cancelled the subscription. It ends with the paid period.'],
    ['de', 'Alice Example hat das Abonnement gekündigt. Es endet mit dem bezahlten Zeitraum.'],
    ['tr', 'Alice Example aboneliği iptal etti. Abonelik, ödenen dönemin sonunda bitecek.'],
  ])('says in %s who cancelled the subscription', async (locale, text) => {
    reader.locale = locale;
    expect(
      await sentence(
        record('billing.subscription.changed.v1', {
          status: 'active',
          cancelAtPeriodEnd: true,
          actor: { kind: 'user', subject: ALICE },
        }),
      ),
    ).toBe(text);
  });

  it('names the limit that was reached, and no limit it has no words for', async () => {
    const reached = (meter: string): AuditRecord =>
      record('entitlement.limit.reached.v1', { meter });
    expect(await sentence(reached('members'))).toBe('A limit of the plan was reached: Members.');
    expect(await sentence(reached('fictional-units'))).toBe('A limit of the plan was reached.');
  });

  it('puts nothing into the future when a clock is ahead', async () => {
    const ahead = record('tenancy.member.added.v1', {}, BOB, '2026-12-15T12:00:30.000Z');
    const html = await render([ahead]);
    expect(html).toContain('now');
    expect(html).not.toContain('in 30 seconds');
  });

  it('shows no code for an event it does not know', async () => {
    expect(await sentence(record('example.thing.happened.v1', {}, BOB))).toBe(
      'Something else happened.',
    );
  });

  it('says when nothing has happened yet', async () => {
    const html = await render([]);
    expect(html).toContain('Nothing has happened yet.');
    expect(html).not.toContain('tenant-activity');
  });

  it('says the activity could not be loaded, and lists none', async () => {
    const html = await render(undefined);
    expect(html).toContain('The activity could not be loaded.');
    expect(html).not.toContain('tenant-activity');
  });
});

describe('the events the audit service records', () => {
  const types = [
    ...Object.values(TENANCY_EVENTS).filter((type) => type !== TENANCY_EVENTS.memberConfirmed),
    ...Object.values(ACCESS_EVENTS),
    ...Object.values(ACCESS_EVENTS_V2),
    ...Object.values(ENTITLEMENT_EVENTS),
    ...Object.values(BILLING_EVENTS),
  ];
  const full = {
    change: 'given',
    subject: BOB,
    role: { key: 'readers' },
    plan: 'team',
    previousPlan: 'free',
  };

  it('each have a sentence of their own, or repeat another', () => {
    const general = types.filter(
      (type) => activityOf(record(type, full, BOB), 'en')?.sentence === 'other',
    );
    expect(general).toEqual([]);
  });

  it.each(['en', 'de', 'tr'])('have every sentence in %s, with all its values', async (locale) => {
    reader.locale = locale;
    const role = { before: READERS, after: READERS, changedBy: ALICE };
    const renamed = { ...READERS, names: { en: 'A', de: 'B', tr: 'C' } };
    const revoked = 'tenancy.invitation.revoked.v1';
    const subscription = 'billing.subscription.changed.v1';
    const records = [
      ...types.map((type) => record(type, full, BOB)),
      ...['created', 'updated', 'deleted'].map((change) =>
        record('access.role.changed.v2', { ...role, change }),
      ),
      record('access.role.changed.v2', { ...role, change: 'updated', after: renamed }),
      record('access.assignments.changed.v2', { ...full, subject: GONE }),
      record('access.assignments.changed.v2', { ...full, change: 'taken' }),
      record('access.assignments.changed.v2', { ...full, change: 'taken', subject: GONE }),
      record('entitlement.limit.reached.v1', { meter: 'members' }),
      record('entitlement.limit.reached.v1', { meter: 'fictional-units' }),
      record('tenancy.member.removed.v1', {}, GONE),
      record('tenancy.member.added.v1', {}, GONE),
      record(revoked, { reason: 'not-sent' }),
      record(subscription, { status: 'active', cancelAtPeriodEnd: true }),
      record(subscription, { status: 'past-due' }),
      record(subscription, { status: 'ended' }),
      ...(['active', 'past-due', 'ended'] as const).map((status) =>
        record(subscription, { status, actor: { kind: 'system' } }),
      ),
      ...[{ kind: 'system' }, { kind: 'user', subject: ALICE }].map((actor) =>
        record(subscription, { status: 'active', cancelAtPeriodEnd: true, actor }),
      ),
      record(subscription, { status: 'active', actor: { kind: 'user', subject: ALICE } }),
      ...[
        { kind: 'system' },
        { kind: 'operator', operator: 'operator-service' },
        { kind: 'user', subject: ALICE },
      ].map((actor) => record('entitlement.plan.changed.v1', { ...full, actor })),
      record('tenancy.invitation.created.v1', {
        invitedBy: ALICE,
        role: { kind: 'system', key: 'owner' },
      }),
      record('entitlement.operator.acted.v1', { action: 'plan.change' }),
      record('example.thing.happened.v1'),
    ];
    const said = new Set<string | undefined>();
    for (const given of records) {
      if (activityOf(given, locale) === undefined) continue;
      const text = await sentence(given);
      said.add(text);
      expect(text).toMatch(/^\S.*\.$/);
      expect(text).not.toMatch(/[{}]|user-|\.v\d|tenant\.activity/);
    }
    // Every sentence of the messages was said above, and no two of them are the same.
    const child = (node: unknown, key: string): unknown =>
      isMessages(node) ? node[key] : undefined;
    const sentences = child(child(child(messagesOf(locale), 'tenant'), 'activity'), 'sentences');
    expect(said.size).toBe(Object.keys(sentences as object).length);
  });
});
