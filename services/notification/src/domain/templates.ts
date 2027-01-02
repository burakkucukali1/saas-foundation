// Domain: the text of a notification's email, per kind and language. Templates are code, like the
// notification kinds (docs/adr/0021): a new kind cannot ship without its text in every language, as
// the type below requires.
import { emailContent, oneLine, type EmailContent } from './email.ts';
import type { Locale, Notification, NotificationKind, NotificationParams } from './notification.ts';

interface NotificationText {
  readonly subject: string;
  readonly heading: string;
  readonly text: string;
}

type Template<K extends NotificationKind> = (
  params: NotificationParams[K],
  tenantName: string,
) => NotificationText;

type Templates = { readonly [K in NotificationKind]: Readonly<Record<Locale, Template<K>>> };

const FOOTER: Readonly<Record<Locale, string>> = {
  en: 'You get this email because you asked for the workspace’s notifications by email. You can stop them in the workspace’s settings.',
  de: 'Sie erhalten diese E-Mail, weil Sie die Benachrichtigungen des Arbeitsbereichs per E-Mail angefordert haben. Sie können sie in den Einstellungen des Arbeitsbereichs abbestellen.',
  tr: 'Bu e-postayı, çalışma alanının bildirimlerini e-posta ile istediğiniz için aldınız. Bunları çalışma alanının ayarlarından durdurabilirsiniz.',
};

const UNSUBSCRIBE: Readonly<Record<Locale, string>> = {
  en: 'Stop these emails',
  de: 'Diese E-Mails abbestellen',
  tr: 'Bu e-postaları durdur',
};

export const TEMPLATES: Templates = {
  'plan-changed': {
    en: ({ plan, previousPlan }, tenant) => ({
      subject: `${tenant}: plan changed to ${plan}`,
      heading: 'The plan changed',
      text: `The plan of ${tenant} changed from ${previousPlan} to ${plan}.`,
    }),
    de: ({ plan, previousPlan }, tenant) => ({
      subject: `${tenant}: Tarif auf ${plan} geändert`,
      heading: 'Der Tarif wurde geändert',
      text: `Der Tarif von ${tenant} wurde von ${previousPlan} auf ${plan} geändert.`,
    }),
    tr: ({ plan, previousPlan }, tenant) => ({
      subject: `${tenant}: plan değişti, yeni plan ${plan}`,
      heading: 'Plan değişti',
      text: `${tenant} çalışma alanının planı değişti: önceki ${previousPlan}, yeni ${plan}.`,
    }),
  },
  'limit-reached': {
    en: ({ meter, limit }, tenant) => ({
      subject: `${tenant}: limit reached for ${meter}`,
      heading: 'A limit is reached',
      text: `${tenant} reached the limit of its plan for ${meter} (${String(limit)}).`,
    }),
    de: ({ meter, limit }, tenant) => ({
      subject: `${tenant}: Grenze für ${meter} erreicht`,
      heading: 'Eine Grenze ist erreicht',
      text: `${tenant} hat die Grenze seines Tarifs für ${meter} erreicht (${String(limit)}).`,
    }),
    tr: ({ meter, limit }, tenant) => ({
      subject: `${tenant}: sınıra ulaşıldı (${meter})`,
      heading: 'Bir sınıra ulaşıldı',
      text: `${tenant} çalışma alanı, planının sınırına ulaştı: ${meter} (${String(limit)}).`,
    }),
  },
};

/**
 * The email of a notification in a language. `tenantName` is how the text names the tenant: the
 * name the subscriber's web app gave at subscribe time (docs/adr/0021). `unsubscribeUrl` opens the page
 * that stops these emails (docs/adr/0069).
 */
export function renderEmail(
  notification: Notification,
  locale: Locale,
  tenantName: string,
  unsubscribeUrl: string,
): EmailContent {
  const { subject, heading, text } = render(notification, locale, oneLine(tenantName));
  return emailContent(locale, {
    subject,
    heading,
    paragraphs: [text],
    footer: FOOTER[locale],
    footerLink: { label: UNSUBSCRIBE[locale], url: unsubscribeUrl },
  });
}

function render(notification: Notification, locale: Locale, tenant: string): NotificationText {
  switch (notification.kind) {
    case 'plan-changed':
      return TEMPLATES['plan-changed'][locale](notification.params, tenant);
    case 'limit-reached':
      return TEMPLATES['limit-reached'][locale](notification.params, tenant);
  }
}
