import { z } from 'zod';
import { EMAIL_LOCALES, type TenantNotification } from './tenant-schemas.ts';

// What the notifications panel says about one notification: a message key of tenant.notifications
// and its values. Kinds belong to the notification service: one this app does not know, or whose
// facts are not as expected, gets the general text instead.

const PARAMS = {
  'plan-changed': z.object({ plan: z.string(), previousPlan: z.string() }),
  'limit-reached': z.object({ meter: z.string(), limit: z.number() }),
} as const;

export type NotificationText =
  | { readonly key: 'kinds.plan-changed'; readonly values: { plan: string; previousPlan: string } }
  | { readonly key: 'kinds.limit-reached'; readonly values: { meter: string; limit: number } }
  | { readonly key: 'kinds.other'; readonly values: Record<string, never> };

export function notificationText(notification: TenantNotification): NotificationText {
  if (notification.kind === 'plan-changed') {
    const params = PARAMS['plan-changed'].safeParse(notification.params);
    if (params.success) return { key: 'kinds.plan-changed', values: params.data };
  } else if (notification.kind === 'limit-reached') {
    const params = PARAMS['limit-reached'].safeParse(notification.params);
    if (params.success) return { key: 'kinds.limit-reached', values: params.data };
  }
  return { key: 'kinds.other', values: {} };
}

/** The language of the emails for the page's locale; English for any other. */
export function emailLocaleOf(locale: string): (typeof EMAIL_LOCALES)[number] {
  return EMAIL_LOCALES.find((candidate) => candidate === locale) ?? 'en';
}
