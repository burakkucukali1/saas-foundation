// The emails the notification service sends for this service, asked with this service's own token
// (docs/adr/0034). It takes these requests from no one else. 204 means:
// - the invitation email (docs/adr/0035) was sent: this service waits for it, and its link is
//   stored nowhere;
// - the welcome email (docs/adr/0039) was accepted: it is queued there with its address until it is
//   sent (docs/adr/0048).
import { ServiceTokenUnavailableError, type ServiceTokens } from '@workspace/auth';
import { MembersUnavailableError } from '../application/members.ts';

export interface NotificationClientOptions {
  readonly notificationUrl: string;
  /** This service's own access tokens (client `tenancy-service`). */
  readonly serviceTokens: ServiceTokens;
  /**
   * How long to wait: the notification service starts its last try of an invitation within 10 s,
   * and one try takes at most 20 s (docs/adr/0048), so 35 s by default.
   */
  readonly timeoutMs?: number;
  /** For tests. */
  readonly fetch?: typeof fetch;
}

/** Posts one email request; throws MembersUnavailableError, naming `what`, when it was not sent. */
export type EmailPoster = (
  tenantId: string,
  resource: 'invitation-emails' | 'welcome-emails',
  body: Readonly<Record<string, string>>,
  what: string,
) => Promise<void>;

export function notificationEmailPoster(options: NotificationClientOptions): EmailPoster {
  const timeoutMs = options.timeoutMs ?? 35_000;
  const send = options.fetch ?? fetch;
  return async (tenantId, resource, body, what) => {
    let token: string;
    try {
      token = await options.serviceTokens.token();
    } catch (error) {
      if (!(error instanceof ServiceTokenUnavailableError)) throw error;
      throw new MembersUnavailableError(`${what}: no service token`, error);
    }
    const target = new URL(options.notificationUrl);
    target.pathname = `${target.pathname.replace(/\/+$/, '')}/tenants/${encodeURIComponent(tenantId)}/${resource}`;
    let response: Response;
    try {
      response = await send(target, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (error) {
      throw new MembersUnavailableError(`${what}: request failed`, error);
    }
    await response.body?.cancel();
    if (response.status !== 204) {
      throw new MembersUnavailableError(`${what}: status ${String(response.status)}`);
    }
  };
}
