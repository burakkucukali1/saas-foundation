// Domain: the email that welcomes the owner of a tenant they made for themselves (docs/adr/0039).
// Like the other emails, its text is code in every language, plain text only, so no value can
// inject markup. It holds no link: the owner signs in where they made the tenant.
import type { Locale } from './notification.ts';
import { oneLine, type EmailContent } from './templates.ts';

const TEMPLATES: Readonly<Record<Locale, (tenant: string) => EmailContent>> = {
  en: (tenant) => ({
    subject: `Welcome to ${tenant}`,
    text: [
      `${tenant} is ready, and you are its owner.`,
      'Sign in to invite your team and choose a plan.',
      'If you did not make this tenant, ignore this email.',
    ].join('\n\n'),
  }),
  de: (tenant) => ({
    subject: `Willkommen bei ${tenant}`,
    text: [
      `${tenant} ist bereit, und Sie sind der Eigentümer.`,
      'Melden Sie sich an, um Ihr Team einzuladen und einen Tarif zu wählen.',
      'Wenn Sie diesen Mandanten nicht angelegt haben, ignorieren Sie diese E-Mail.',
    ].join('\n\n'),
  }),
};

/** The welcome email in a language. */
export function renderWelcomeEmail(tenantName: string, locale: Locale): EmailContent {
  const content = TEMPLATES[locale](oneLine(tenantName));
  return { subject: oneLine(content.subject), text: `${content.text}\n` };
}
