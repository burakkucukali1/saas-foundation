// The email provider of the local stack (docs/adr/0048), decided once for both senders: the
// notification service (web/local-services.ts) and Keycloak, which sends the emails that carry its
// own action links. Mailpit, unless the person's .env holds a Resend key and a sender address.
import type { InfraPorts } from './ports.ts';

export type LocalEmailProvider =
  | { readonly name: 'mailpit'; readonly from: string }
  | { readonly name: 'resend'; readonly from: string; readonly apiKey: string };

/** The keys of .env that turn Resend on, both or none. */
export const RESEND_KEYS = ['RESEND_API_KEY', 'RESEND_EMAIL_FROM'] as const;

const MAILPIT: LocalEmailProvider = { name: 'mailpit', from: 'notifications@example.test' };

/** Throws, naming the missing key but no value, when only one of the two is set. */
export function localEmailProvider(dotenv: Readonly<Record<string, string>>): LocalEmailProvider {
  const [apiKey, from] = RESEND_KEYS.map((key) => (dotenv[key] ?? '').trim());
  if (!apiKey && !from) return MAILPIT;
  if (!apiKey || !from) {
    const missing = RESEND_KEYS[apiKey ? 1 : 0];
    throw new Error(`Resend needs ${RESEND_KEYS.join(' and ')} in .env: ${missing} is empty.`);
  }
  return { name: 'resend', apiKey, from };
}

/** The same .env without Resend: the end-to-end tests read their emails in Mailpit, always. */
export function withoutResend(
  dotenv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return { ...dotenv, ...Object.fromEntries(RESEND_KEYS.map((key) => [key, ''])) };
}

/**
 * The environment of `pnpm resend:check`: the shell's, with the env file's Resend settings
 * and the switch the live test asks for. Throws,
 * without a value, when they are not set.
 */
export function resendCheckEnv(
  shell: Readonly<Record<string, string | undefined>>,
  dotenv: Readonly<Record<string, string>>,
): Record<string, string | undefined> {
  const provider = localEmailProvider(dotenv);
  if (provider.name !== 'resend') {
    throw new Error(`Resend is off: ${RESEND_KEYS.join(' and ')} in .env are empty.`);
  }
  return {
    ...shell,
    RESEND_LIVE: '1',
    RESEND_API_KEY: provider.apiKey,
    RESEND_EMAIL_FROM: provider.from,
  };
}

/** The notification service's settings for the provider. */
export function notificationEmailEnv(
  provider: LocalEmailProvider,
  ports: Pick<InfraPorts, 'MAILPIT_SMTP_PORT'>,
): Readonly<Record<string, string>> {
  return {
    EMAIL_FROM: provider.from,
    // Always set, so a key in the shell's own environment never takes effect.
    RESEND_API_KEY: provider.name === 'resend' ? provider.apiKey : '',
    SMTP_URL: `smtp://127.0.0.1:${String(ports.MAILPIT_SMTP_PORT)}`,
    // Mailpit, on this machine, offers no TLS.
    SMTP_REQUIRE_TLS: 'false',
  };
}

/**
 * Keycloak's `smtpServer` for the provider: Mailpit inside the compose network, or Resend's SMTP
 * server with implicit TLS (https://resend.com/docs/send-with-smtp). It holds the key: for stdin
 * only, never an argument or a log.
 */
export function realmSmtpServer(
  provider: LocalEmailProvider,
  displayName: string,
): Readonly<Record<string, string>> {
  const sender = { from: provider.from, fromDisplayName: displayName };
  if (provider.name === 'mailpit') {
    return {
      ...sender,
      host: 'mailpit',
      port: '1025',
      ssl: 'false',
      starttls: 'false',
      auth: 'false',
    };
  }
  return {
    ...sender,
    host: 'smtp.resend.com',
    port: '465',
    ssl: 'true',
    starttls: 'false',
    auth: 'true',
    user: 'resend',
    password: provider.apiKey,
  };
}
