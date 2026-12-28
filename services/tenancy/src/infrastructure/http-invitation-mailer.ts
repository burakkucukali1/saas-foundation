// The notification service sends an invitation's email (docs/adr/0035), while this request waits:
// the link with the secret stays only in the email.
import type { InvitationMailer } from '../application/invitations.ts';
import { notificationEmailPoster, type NotificationClientOptions } from './notification-client.ts';

export type InvitationMailerOptions = NotificationClientOptions;

export function httpInvitationMailer(options: InvitationMailerOptions): InvitationMailer {
  const post = notificationEmailPoster(options);
  return {
    send: (tenantId, email) =>
      post(
        tenantId,
        'invitation-emails',
        { ...email, expiresAt: email.expiresAt.toISOString() },
        'send the invitation email',
      ),
  };
}
