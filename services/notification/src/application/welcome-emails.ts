// Application layer: the email that welcomes the owner of a tenant they made for themselves
// (docs/adr/0039). Only the tenancy service asks for it, with its own identity (docs/adr/0034); the
// handler checks that. The email is sent while the caller waits and is not stored. When the mail
// server does not take it, the caller learns so; the tenant stays all the same.
import type { Locale } from '../domain/notification.ts';
import { renderWelcomeEmail } from '../domain/welcome-email.ts';
import { EmailUnavailableError } from './invitation-emails.ts';
import type { EmailSender } from './notifications.ts';

export interface WelcomeEmailRequest {
  readonly to: string;
  readonly locale: Locale;
  readonly tenantName: string;
}

/** The declared return type of welcomeEmails, not a port: there is one implementation. */
export interface WelcomeEmails {
  /** Resolves once the mail server took the email; EmailUnavailableError otherwise. */
  send(request: WelcomeEmailRequest): Promise<void>;
}

export function welcomeEmails(dependencies: { readonly sender: EmailSender }): WelcomeEmails {
  return {
    async send(request) {
      const content = renderWelcomeEmail(request.tenantName, request.locale);
      try {
        await dependencies.sender.send({ to: request.to, ...content });
      } catch (error) {
        throw new EmailUnavailableError(error);
      }
    },
  };
}
