// Domain: the text of a notification's email, per kind and language. Templates are code, like the
// notification kinds (docs/adr/0021): a new kind cannot ship without its text in every language, as
// the type below requires. Plain text only, so no value can inject markup.
import type { Locale, Notification, NotificationKind, NotificationParams } from './notification.ts';

export interface EmailContent {
  readonly subject: string;
  readonly text: string;
}

type Template<K extends NotificationKind> = (
  params: NotificationParams[K],
  tenantName: string,
) => EmailContent;

type Templates = { readonly [K in NotificationKind]: Readonly<Record<Locale, Template<K>>> };

const FOOTER: Readonly<Record<Locale, string>> = {
  en: 'You get this email because you asked for the tenant’s notifications by email. You can stop them on the tenant’s page.',
  de: 'Sie erhalten diese E-Mail, weil Sie die Benachrichtigungen des Mandanten per E-Mail angefordert haben. Sie können sie auf der Seite des Mandanten abbestellen.',
};

export const TEMPLATES: Templates = {
  'plan-changed': {
    en: ({ plan, previousPlan }, tenant) => ({
      subject: `${tenant}: plan changed to ${plan}`,
      text: `The plan of ${tenant} changed from ${previousPlan} to ${plan}.`,
    }),
    de: ({ plan, previousPlan }, tenant) => ({
      subject: `${tenant}: Tarif auf ${plan} geändert`,
      text: `Der Tarif von ${tenant} wurde von ${previousPlan} auf ${plan} geändert.`,
    }),
  },
  'limit-reached': {
    en: ({ meter, limit }, tenant) => ({
      subject: `${tenant}: limit reached for ${meter}`,
      text: `${tenant} reached the limit of its plan for ${meter} (${String(limit)}).`,
    }),
    de: ({ meter, limit }, tenant) => ({
      subject: `${tenant}: Grenze für ${meter} erreicht`,
      text: `${tenant} hat die Grenze seines Tarifs für ${meter} erreicht (${String(limit)}).`,
    }),
  },
};

/**
 * Line breaks would let a value start new mail headers in the subject; they never get there. Nor
 * do invisible format characters (\p{Cf}: bidirectional controls and marks, zero-width spaces), which
 * could make a subject read as something else.
 */
export function oneLine(value: string): string {
  return value.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\p{Cf}/gu, '');
}

/**
 * The email of a notification in a language. `tenantName` is how the text names the tenant: the
 * name the subscriber's web app gave at subscribe time (docs/adr/0021).
 */
export function renderEmail(
  notification: Notification,
  locale: Locale,
  tenantName: string,
): EmailContent {
  const content = render(notification, locale, oneLine(tenantName));
  return {
    subject: oneLine(content.subject),
    text: `${content.text}\n\n${FOOTER[locale]}\n`,
  };
}

function render(notification: Notification, locale: Locale, tenant: string): EmailContent {
  switch (notification.kind) {
    case 'plan-changed':
      return TEMPLATES['plan-changed'][locale](notification.params, tenant);
    case 'limit-reached':
      return TEMPLATES['limit-reached'][locale](notification.params, tenant);
  }
}
