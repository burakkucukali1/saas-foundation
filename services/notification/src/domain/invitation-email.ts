// Domain: the email that invites someone to a tenant (docs/adr/0035). Like the notification emails,
// its text is code in every language, plain text only, so no value can inject markup.
import type { Locale } from './notification.ts';
import { oneLine, type EmailContent } from './templates.ts';

export interface Invitation {
  /** How the email names the tenant. */
  readonly tenantName: string;
  /** The link that accepts the invitation: it holds the invitation's secret. */
  readonly acceptUrl: string;
  readonly expiresAt: Date;
}

type Template = (invitation: Invitation, tenant: string, expires: string) => EmailContent;

const TEMPLATES: Readonly<Record<Locale, Template>> = {
  en: ({ acceptUrl }, tenant, expires) => ({
    subject: `You are invited to ${tenant}`,
    text: [
      `You are invited to join ${tenant}.`,
      `Sign in and accept the invitation here: ${acceptUrl}`,
      `The link works once, until ${expires} (UTC).`,
      'If you did not expect this invitation, ignore this email.',
    ].join('\n\n'),
  }),
  de: ({ acceptUrl }, tenant, expires) => ({
    subject: `Einladung zu ${tenant}`,
    text: [
      `Sie sind eingeladen, ${tenant} beizutreten.`,
      `Melden Sie sich an und nehmen Sie die Einladung hier an: ${acceptUrl}`,
      `Der Link gilt einmal, bis ${expires} (UTC).`,
      'Wenn Sie diese Einladung nicht erwartet haben, ignorieren Sie diese E-Mail.',
    ].join('\n\n'),
  }),
};

/** The moment in a form every language reads alike: `2026-12-31 18:00`. */
function utcMinute(at: Date): string {
  return at.toISOString().slice(0, 16).replace('T', ' ');
}

/** The invitation email in a language. */
export function renderInvitationEmail(invitation: Invitation, locale: Locale): EmailContent {
  const content = TEMPLATES[locale](
    invitation,
    oneLine(invitation.tenantName),
    utcMinute(invitation.expiresAt),
  );
  return { subject: oneLine(content.subject), text: `${content.text}\n` };
}
