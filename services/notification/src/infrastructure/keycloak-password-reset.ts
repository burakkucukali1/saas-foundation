// Infrastructure: the password reset email through Keycloak's Admin REST API (docs/adr/0050). The
// service calls it as its own client, `notification-service`, whose account may manage users and
// nothing else. Keycloak makes the link, writes the email with the realm's theme and sends it.
import type { ServiceTokens } from '@workspace/auth';
import {
  PasswordResetNotSentError,
  type PasswordResetSender,
} from '../application/password-reset-emails.ts';

/** How long the link works. Keycloak's default for this email is 12 hours. */
export const RESET_LINK_LIFESPAN_S = 60 * 60;

/** Keycloak answers once its mail server took the email. */
const TIMEOUT_MS = 15_000;

/** Keycloak refused or failed. Its own words are left out: they can name the user. */
export class KeycloakAdminError extends PasswordResetNotSentError {
  override readonly name: string;

  constructor(status: number) {
    super(`Keycloak answered with status ${String(status)}`);
    this.name = `KeycloakAdminError (${String(status)})`;
  }
}

/** The Admin REST API of the issuer's realm: `<keycloak>/admin/realms/<realm>`. */
export function adminBaseUrl(issuer: string): string {
  const match = /^(.*)\/realms\/([^/]+)\/?$/.exec(issuer);
  if (match === null) throw new Error('The issuer is not the URL of a Keycloak realm.');
  return `${match[1] ?? ''}/admin/realms/${match[2] ?? ''}`;
}

export function keycloakPasswordResetSender(options: {
  readonly issuer: string;
  readonly tokens: ServiceTokens;
  /** For tests. */
  readonly fetch?: typeof fetch;
}): PasswordResetSender {
  const base = adminBaseUrl(options.issuer);
  const send = options.fetch ?? fetch;
  return {
    async send(subject) {
      const token = await options.tokens.token().catch((error: unknown) => {
        // Without a token Keycloak was not even asked.
        throw new PasswordResetNotSentError('No token for Keycloak.', { cause: error });
      });
      const user = `${base}/users/${encodeURIComponent(subject)}`;
      const response = await send(
        `${user}/execute-actions-email?lifespan=${String(RESET_LINK_LIFESPAN_S)}`,
        {
          method: 'PUT',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(['UPDATE_PASSWORD']),
          signal: AbortSignal.timeout(TIMEOUT_MS),
          redirect: 'error',
        },
      );
      await response.body?.cancel();
      if (!response.ok) throw new KeycloakAdminError(response.status);
    },
  };
}
