// The notification service sends the welcome email of a self-service tenant (docs/adr/0039), to the
// owner's verified address, while this request waits.
import type { WelcomeMailer } from '../application/self-service.ts';
import { notificationEmailPoster, type NotificationClientOptions } from './notification-client.ts';

export function httpWelcomeMailer(options: NotificationClientOptions): WelcomeMailer {
  const post = notificationEmailPoster(options);
  return {
    send: (tenantId, email) =>
      post(tenantId, 'welcome-emails', { ...email }, 'send the welcome email'),
  };
}
