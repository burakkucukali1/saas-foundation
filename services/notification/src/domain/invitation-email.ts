// Domain: the email that invites someone to a tenant (docs/adr/0035). Like the other emails', its
// text is code in every language.
import { emailContent, oneLine, type EmailContent, type EmailText } from './email.ts';
import type { Locale } from './notification.ts';

export interface Invitation {
  /** How the email names the tenant. */
  readonly tenantName: string;
  /** The link that accepts the invitation: it holds the invitation's secret. */
  readonly acceptUrl: string;
  readonly expiresAt: Date;
}

type Template = (invitation: Invitation, tenant: string, expires: string) => EmailText;

const TEMPLATES: Readonly<Record<Locale, Template>> = {
  en: ({ acceptUrl }, tenant, expires) => ({
    subject: `You are invited to ${tenant}`,
    heading: `Join ${tenant}`,
    paragraphs: [
      `You are invited to join ${tenant}.`,
      `Sign in and accept the invitation. The link works once, until ${expires} (UTC).`,
    ],
    action: {
      label: 'Accept the invitation',
      url: acceptUrl,
      hint: 'If the button does not work, open this link:',
    },
    closing: ['If you did not expect this invitation, ignore this email.'],
    footer: `You get this email because a member of ${tenant} invited this address.`,
  }),
  de: ({ acceptUrl }, tenant, expires) => ({
    subject: `Einladung zu ${tenant}`,
    heading: `${tenant} beitreten`,
    paragraphs: [
      `Sie sind eingeladen, ${tenant} beizutreten.`,
      `Melden Sie sich an und nehmen Sie die Einladung an. Der Link gilt einmal, bis ${expires} (UTC).`,
    ],
    action: {
      label: 'Einladung annehmen',
      url: acceptUrl,
      hint: 'Falls die Schaltfläche nicht funktioniert, öffnen Sie diesen Link:',
    },
    closing: ['Wenn Sie diese Einladung nicht erwartet haben, ignorieren Sie diese E-Mail.'],
    footer: `Sie erhalten diese E-Mail, weil ein Mitglied von ${tenant} diese Adresse eingeladen hat.`,
  }),
  tr: ({ acceptUrl }, tenant, expires) => ({
    subject: `Davet: ${tenant}`,
    heading: `Davet: ${tenant}`,
    paragraphs: [
      `${tenant} çalışma alanına katılmaya davet edildiniz.`,
      `Oturum açın ve daveti kabul edin. Bağlantı bir kez kullanılabilir; son geçerlilik: ${expires} (UTC).`,
    ],
    action: {
      label: 'Daveti kabul et',
      url: acceptUrl,
      hint: 'Düğme çalışmazsa şu bağlantıyı açın:',
    },
    closing: ['Bu daveti beklemiyorsanız bu e-postayı dikkate almayın.'],
    footer: `Bu e-postayı, ${tenant} çalışma alanının bir üyesi bu adresi davet ettiği için aldınız.`,
  }),
};

/** The moment in a form every language reads alike: `2026-12-31 18:00`. */
function utcMinute(at: Date): string {
  return at.toISOString().slice(0, 16).replace('T', ' ');
}

/** The invitation email in a language. */
export function renderInvitationEmail(invitation: Invitation, locale: Locale): EmailContent {
  return emailContent(
    locale,
    TEMPLATES[locale](invitation, oneLine(invitation.tenantName), utcMinute(invitation.expiresAt)),
  );
}
