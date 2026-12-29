import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createFormatter, createTranslator, type AbstractIntlMessages } from 'next-intl';
import type * as NextIntl from 'next-intl';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '@workspace/web-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCALES } from '../src/i18n/locales.ts';
import { emailLocaleOf, notificationText } from '../src/lib/notification.ts';
import { EMAIL_LOCALES } from '../src/lib/tenant-schemas.ts';
import type { NotificationPanelData } from '../src/server/tenant-data.ts';

// The notifications panel with the real messages; next-intl's server helpers stand in for the
// request's locale and time zone. The email switch is a client component: here it renders its
// first state only (its requests go through the BFF route, covered end to end in e2e/).

function isMessages(value: unknown): value is AbstractIntlMessages {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readMessages(locale: string): AbstractIntlMessages {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(import.meta.dirname, '..', 'messages', `${locale}.json`), 'utf8'),
  );
  if (!isMessages(parsed)) throw new Error(`messages/${locale}.json is not an object`);
  return parsed;
}

const messages = readMessages('en');

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({
  getTranslations: (namespace: string) =>
    Promise.resolve(createTranslator({ locale: 'en', messages, namespace, timeZone: 'UTC' })),
  getFormatter: () => Promise.resolve(createFormatter({ locale: 'en', timeZone: 'UTC' })),
}));
vi.mock('next-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof NextIntl>();
  return {
    ...actual,
    useLocale: () => 'en',
    useTranslations: (namespace: string) =>
      actual.createTranslator({ locale: 'en', messages, namespace, timeZone: 'UTC' }),
  };
});
// The switch's request state, which a test sets before it renders.
const mutation = vi.hoisted((): { isError: boolean; error: unknown } => ({
  isError: false,
  error: null,
}));
vi.mock('@tanstack/react-query', () => ({
  useMutation: () => ({
    isPending: false,
    isError: mutation.isError,
    error: mutation.error,
    mutate: () => undefined,
  }),
}));

const { NotificationsPanel } =
  await import('../src/app/(app)/t/[tenantSlug]/notifications-panel.tsx');

async function render(data: NotificationPanelData | undefined): Promise<string> {
  const element: ReactNode = await NotificationsPanel({ tenantSlug: 'north', data });
  return renderToStaticMarkup(element);
}

const planChanged = {
  id: '0f000000-0000-4000-8000-000000000002',
  kind: 'plan-changed',
  params: { plan: 'standard', previousPlan: 'free' },
  occurredAt: '2026-12-19T10:30:00.000Z',
};

afterEach(() => {
  mutation.isError = false;
  mutation.error = null;
});

describe('the notifications panel', () => {
  it('explains a refusal for an account without a verified address, and other failures', async () => {
    const data: NotificationPanelData = {
      notifications: { items: [] },
      subscription: { subscribed: false },
    };
    mutation.isError = true;
    mutation.error = new ApiError(422);
    const unverified = await render(data);
    expect(unverified).toContain('Your account has no verified email address.');
    expect(unverified).not.toContain('The choice could not be saved.');
    mutation.error = new ApiError(502);
    const failed = await render(data);
    expect(failed).toContain('The choice could not be saved. Try again.');
    expect(failed).not.toContain('Your account has no verified email address.');
  });

  it('lists each notification with its text and time, in UTC', async () => {
    const html = await render({
      notifications: {
        items: [
          planChanged,
          {
            id: '0f000000-0000-4000-8000-000000000001',
            kind: 'limit-reached',
            params: { meter: 'members', limit: 3000 },
            occurredAt: '2026-12-19T10:00:00.000Z',
          },
        ],
      },
      subscription: { subscribed: false },
    });
    expect(html).toContain('data-testid="tenant-notifications"');
    expect(html).toContain('The plan changed from free to standard.');
    expect(html).toContain('The limit for members (3,000) is reached.');
    expect(html).toContain('data-kind="plan-changed"');
    expect(html).toContain('Dec 19, 2026, 10:30 AM UTC');
  });

  it('says when there is nothing yet, and when the service did not answer', async () => {
    expect(
      await render({ notifications: { items: [] }, subscription: { subscribed: false } }),
    ).toContain('No notifications yet.');
    const failed = await render(undefined);
    expect(failed).toContain('The notifications could not be loaded.');
    expect(failed).not.toContain('data-testid="email-subscription"');
  });

  it('offers to email them, or names the address they go to', async () => {
    const off = await render({ notifications: { items: [] }, subscription: { subscribed: false } });
    expect(off).toContain('You do not get these notifications by email.');
    expect(off).toContain('Email me these notifications');
    const on = await render({
      notifications: { items: [] },
      subscription: { subscribed: true, address: 'alice@example.test', locale: 'en' },
    });
    expect(on).toContain('You get these notifications by email at alice@example.test.');
    expect(on).toContain('Stop the emails');
  });

  it('escapes what the services send', async () => {
    const html = await render({
      notifications: {
        items: [{ ...planChanged, params: { plan: '<b>x</b>', previousPlan: 'free' } }],
      },
      subscription: { subscribed: false },
    });
    expect(html).not.toContain('<b>x</b>');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});

describe('notificationText', () => {
  it('gives a kind this app does not know, or facts it cannot read, the general text', () => {
    expect(notificationText({ ...planChanged, kind: 'something-new' }).key).toBe('kinds.other');
    expect(notificationText({ ...planChanged, params: { plan: 1 } }).key).toBe('kinds.other');
  });

  it('has every text in English and German', () => {
    const de = readMessages('de');
    const keys = (all: AbstractIntlMessages): string[] => {
      const tenant = all['tenant'];
      const block = isMessages(tenant) ? tenant['notifications'] : undefined;
      const flatten = (value: unknown, prefix: string): string[] =>
        isMessages(value)
          ? Object.entries(value).flatMap(([key, inner]) => flatten(inner, `${prefix}.${key}`))
          : [prefix];
      return flatten(block, 'notifications').sort();
    };
    expect(keys(de)).toEqual(keys(messages));
    expect(keys(messages)).toContain('notifications.kinds.plan-changed');
  });
});

describe('emailLocaleOf', () => {
  it("offers emails in every language of the web app (a new one needs the service's too)", () => {
    expect([...EMAIL_LOCALES].sort()).toEqual([...LOCALES].sort());
  });

  it("writes emails in the page's language, English for any other", () => {
    expect(emailLocaleOf('de')).toBe('de');
    expect(emailLocaleOf('en')).toBe('en');
    expect(emailLocaleOf('fr')).toBe('en');
  });
});
