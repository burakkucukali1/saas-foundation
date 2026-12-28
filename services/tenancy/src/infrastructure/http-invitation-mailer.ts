// The notification service sends an invitation's email (docs/adr/0035), asked with this service's own
// token (docs/adr/0034): it takes the request from no one else. It sends while this request waits
// and stores nothing, so the link with the secret stays only in the email. Anything but 204 means
// the email was not sent.
import { ServiceTokenUnavailableError, type ServiceTokens } from '@workspace/auth';
import type { InvitationMailer } from '../application/invitations.ts';
import { MembersUnavailableError } from '../application/members.ts';

export interface InvitationMailerOptions {
  readonly notificationUrl: string;
  /** This service's own access tokens (client `tenancy-service`). */
  readonly serviceTokens: ServiceTokens;
  /**
   * How long to wait: the notification service waits up to 10 s for each step of the mail server
   * (connection, greeting, message), so 35 s by default.
   */
  readonly timeoutMs?: number;
  /** For tests. */
  readonly fetch?: typeof fetch;
}

const WHAT = 'send the invitation email';

export function httpInvitationMailer(options: InvitationMailerOptions): InvitationMailer {
  const timeoutMs = options.timeoutMs ?? 35_000;
  const send = options.fetch ?? fetch;
  return {
    async send(tenantId, email) {
      let token: string;
      try {
        token = await options.serviceTokens.token();
      } catch (error) {
        if (!(error instanceof ServiceTokenUnavailableError)) throw error;
        throw new MembersUnavailableError(`${WHAT}: no service token`, error);
      }
      const target = new URL(options.notificationUrl);
      target.pathname = `${target.pathname.replace(/\/+$/, '')}/tenants/${encodeURIComponent(tenantId)}/invitation-emails`;
      let response: Response;
      try {
        response = await send(target, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ ...email, expiresAt: email.expiresAt.toISOString() }),
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        });
      } catch (error) {
        throw new MembersUnavailableError(`${WHAT}: request failed`, error);
      }
      await response.body?.cancel();
      if (response.status !== 204) {
        throw new MembersUnavailableError(`${WHAT}: status ${String(response.status)}`);
      }
    },
  };
}
