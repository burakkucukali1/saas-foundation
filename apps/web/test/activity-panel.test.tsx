import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createFormatter, createTranslator, type AbstractIntlMessages } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ACCESS_EVENTS,
  ACCESS_EVENTS_V2,
  ENTITLEMENT_EVENTS,
  TENANCY_EVENTS,
} from '@workspace/contracts';
import { describe, expect, it, vi } from 'vitest';
import { activityKey } from '../src/lib/activity.ts';
import type { AuditRecords } from '../src/lib/tenant-schemas.ts';

// The activity panel with the real English messages; next-intl's server helpers stand in for the
// request's locale and time zone, as src/i18n/request.ts sets them.

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const parsed: unknown = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'messages', 'en.json'), 'utf8'),
);
if (!isMessages(parsed)) throw new Error('messages/en.json is not an object');
const messages = parsed;

vi.mock('next-intl/server', () => ({
  getLocale: () => Promise.resolve('en'),
  getTranslations: (namespace: string) =>
    Promise.resolve(createTranslator({ locale: 'en', messages, namespace, timeZone: 'UTC' })),
  getFormatter: () => Promise.resolve(createFormatter({ locale: 'en', timeZone: 'UTC' })),
}));

const { ActivityPanel } =
  await import('../src/app/(app)/t/[tenantSlug]/settings/activity/activity-panel.tsx');

async function render(records: AuditRecords | undefined): Promise<string> {
  return renderToStaticMarkup(await ActivityPanel({ records }));
}

const ROLE = '0c0c0c0c-0000-4000-8000-00000000000c';

describe('the activity panel', () => {
  it('lists each record with its label, time and detail', async () => {
    const html = await render({
      items: [
        {
          id: '00000000-0000-4000-8000-000000000002',
          type: 'access.role.changed.v1',
          occurredAt: '2026-12-15T10:30:00.000Z',
          payload: { roleId: ROLE },
        },
        {
          id: '00000000-0000-4000-8000-000000000001',
          type: 'tenancy.member.added.v1',
          subject: 'user-a',
          occurredAt: '2026-12-15T10:00:00.000Z',
          payload: { subject: 'user-a', version: 1 },
        },
      ],
    });
    expect(html).toContain('data-testid="tenant-activity"');
    expect(html).toContain('Role created, changed or deleted');
    expect(html).toContain(ROLE);
    expect(html).toContain('Member added');
    expect(html).toContain('user-a');
    expect(html).toContain('dateTime="2026-12-15T10:30:00.000Z"');
    expect(html).toContain('Dec 15, 2026, 10:30 AM UTC');
    // Newest first, as the audit service sent them.
    expect(html.indexOf('Member added')).toBeGreaterThan(-1);
    expect(html.indexOf('Role created, changed or deleted')).toBeLessThan(
      html.indexOf('Member added'),
    );
  });

  it('names a role change of version 2 by the role, not by its id', async () => {
    const html = await render({
      items: [
        {
          id: '00000000-0000-4000-8000-000000000004',
          type: 'access.role.changed.v2',
          occurredAt: '2026-12-15T10:30:00.000Z',
          payload: {
            roleId: ROLE,
            change: 'updated',
            before: { name: 'readers', permissions: ['access.roles.read'] },
            after: { name: 'viewers', permissions: ['access.roles.read'] },
          },
        },
      ],
    });
    expect(html).toContain('Role created, changed or deleted');
    expect(html).toContain('readers → viewers');
    expect(html).not.toContain(ROLE);
  });

  it('has a label for every event the audit service records', () => {
    const child = (node: unknown, key: string): unknown =>
      isMessages(node) ? node[key] : undefined;
    const labels = child(child(child(messages, 'tenant'), 'activity'), 'events');
    const types = [
      // Not recorded: it repeats what is known already (docs/adr/0057).
      ...Object.values(TENANCY_EVENTS).filter((type) => type !== TENANCY_EVENTS.memberConfirmed),
      ...Object.values(ACCESS_EVENTS),
      ...Object.values(ACCESS_EVENTS_V2),
      ...Object.values(ENTITLEMENT_EVENTS),
    ];
    expect(types.filter((type) => typeof child(labels, activityKey(type)) !== 'string')).toEqual(
      [],
    );
  });

  it('shows the type of an event it has no label for', async () => {
    const html = await render({
      items: [
        {
          id: '00000000-0000-4000-8000-000000000003',
          type: 'example.thing.happened.v1',
          occurredAt: '2026-12-15T10:00:00.000Z',
          payload: {},
        },
      ],
    });
    expect(html).toContain('example.thing.happened.v1');
  });

  it('says when nothing is recorded yet', async () => {
    const html = await render({ items: [] });
    expect(html).toContain('Nothing recorded yet.');
    expect(html).not.toContain('tenant-activity');
  });

  it('says the activity could not be loaded, and lists none', async () => {
    const html = await render(undefined);
    expect(html).toContain('The activity could not be loaded.');
    expect(html).not.toContain('tenant-activity');
  });
});
