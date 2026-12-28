// Application layer: the email that invites someone to a tenant (docs/adr/0035). Only the tenancy
// service asks for it, with its own identity (docs/adr/0034); the handler checks that. The email is
// sent while the caller waits and is not stored: its link holds the invitation's secret, which
// stays nowhere but in the email. When the mail server does not take it, the caller learns so and
// withdraws the invitation.
import { renderInvitationEmail, type Invitation } from '../domain/invitation-email.ts';
import type { Locale } from '../domain/notification.ts';
import type { EmailSender } from './notifications.ts';

/** The mail server did not take the email (503). */
export class EmailUnavailableError extends Error {
  constructor(cause: unknown) {
    super('The email could not be sent.', { cause });
    this.name = 'EmailUnavailableError';
  }
}

export interface InvitationEmailRequest extends Invitation {
  readonly to: string;
  readonly locale: Locale;
}

/** The declared return type of invitationEmails, not a port: there is one implementation. */
export interface InvitationEmails {
  /** Resolves once the mail server took the email; EmailUnavailableError otherwise. */
  send(request: InvitationEmailRequest): Promise<void>;
}

export function invitationEmails(dependencies: { readonly sender: EmailSender }): InvitationEmails {
  return {
    async send(request) {
      const content = renderInvitationEmail(request, request.locale);
      try {
        await dependencies.sender.send({ to: request.to, ...content });
      } catch (error) {
        throw new EmailUnavailableError(error);
      }
    },
  };
}
