import { issuerUrl } from '@workspace/auth';
import { accessUrl } from '@workspace/authz';
import { booleanFlag, port } from '@workspace/config';
import { LOG_LEVELS } from '@workspace/logger';
import { z } from 'zod';
import type { EmailProvider } from './infrastructure/email-provider.ts';

/** Service name: database `<name>`, roles `<name>_migrator` and `<name>_app`, telemetry service name. */
export const SERVICE_NAME = 'notification';

/** This machine: the only place where the links in emails may do without TLS. */
const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

/** Environment of the running service. Connection strings carry passwords: never log them. */
export const serviceConfig = z
  .object({
    PORT: port().default(3000),
    HOST: z.string().min(1).default('0.0.0.0'),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    /** The app role (`<name>_app`): DML only. */
    DATABASE_URL: postgresUrl,
    /**
     * The service's broker user (`<name>`, infra/rabbitmq): consumes the events of the
     * entitlement, tenancy and access services. The service starts and serves without the broker; the events wait in their
     * queues until it is back.
     */
    RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
    /** `<keycloak>/realms/<realm>`: access tokens must carry exactly this issuer (docs/adr/0009). */
    OIDC_ISSUER: issuerUrl,
    /** The audience every accepted access token must contain. */
    TOKEN_AUDIENCE: z.string().min(1).default('api'),
    /**
     * The access service, such as `http://access:3000`: every request is let through only when it
     * allows the caller (docs/adr/0013). The caller's token is forwarded to it, so outside one private
     * network use https.
     */
    ACCESS_URL: accessUrl,
    /**
     * The secret of this service's own Keycloak client, `notification-service` (client credentials
     * only): with it Keycloak emails a user the link to choose a new password (docs/adr/0050),
     * and it reads changes of two-factor authentication (docs/adr/0053). Its account may manage the
     * realm's users, so never log it.
     */
    SERVICE_CLIENT_SECRET: z.string().min(16),
    /**
     * The secret of the client `notifier-service`: with it the service asks the access service who may
     * still read a tenant's notifications (docs/adr/0069). Not the client above, whose token could
     * change users.
     */
    NOTIFIER_CLIENT_SECRET: z.string().min(16),
    /**
     * Signs the links that stop the emails (docs/adr/0069). A new value ends the links of the emails
     * already sent.
     */
    UNSUBSCRIBE_SECRET: z.string().min(32),
    /** The web app's origin, where those links lead; https outside this machine. */
    WEB_APP_ORIGIN: z
      .url({ protocol: /^https?$/ })
      .refine((value) => new URL(value).origin === value, { error: 'must be an origin' })
      .refine((value) => value.startsWith('https:') || LOOPBACK.has(new URL(value).hostname), {
        error: 'must use https',
      }),
    /**
     * Resend's API key: set, every email goes through Resend, and SMTP_URL is not used
     * (docs/adr/0048). A secret, from the generated .env or the deployment's secret store. Empty
     * is the same as not set.
     */
    RESEND_API_KEY: z
      .string()
      .regex(/^\S*$/, 'must not contain spaces')
      .transform((value) => (value === '' ? undefined : value))
      .optional(),
    /**
     * The mail server, required without RESEND_API_KEY: `smtp://host:port` (with STARTTLS) or
     * `smtps://host:port`. Locally Mailpit, without a login. A relay that needs one takes it in the
     * URL, which is then a secret: it comes from the generated .env or the deployment's secret store,
     * never from the repository. Options in the URL's query (nodemailer reads some, such as turning
     * TLS checks off) are refused.
     */
    SMTP_URL: z
      .url({ protocol: /^smtps?$/ })
      .refine((value) => new URL(value).search === '' && new URL(value).hash === '', {
        error: 'must have no query or fragment',
      })
      .optional(),
    /**
     * Whether an `smtp://` connection must switch to TLS (STARTTLS) before it logs in or sends: true
     * unless set to `false`, which only a local mail server without TLS (Mailpit) needs. A login in
     * the URL is refused without TLS.
     */
    SMTP_REQUIRE_TLS: booleanFlag().default(true),
    /** The sender address of every email: an address of the product's own domain (SPF, DMARC). */
    EMAIL_FROM: z.email(),
    /** The product's name in every email: the sender's name and the layout's header. */
    EMAIL_PRODUCT_NAME: z
      .string()
      .min(1)
      .max(100)
      .regex(/^\P{Cc}*$/u, 'must not contain control characters')
      .default('SaaS Foundation'),
    /** The pause between two rounds of the email dispatcher. */
    EMAIL_DISPATCH_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(2000),
    /** The pause between two looks at Keycloak's account changes (docs/adr/0053). */
    ACCOUNT_CHANGES_INTERVAL_MS: z.coerce.number().int().min(1000).max(3_600_000).default(10_000),
  })
  .refine((config) => config.RESEND_API_KEY !== undefined || config.SMTP_URL !== undefined, {
    error: 'is required without RESEND_API_KEY',
    path: ['SMTP_URL'],
  })
  .refine(
    (config) =>
      config.SMTP_REQUIRE_TLS ||
      config.SMTP_URL === undefined ||
      (new URL(config.SMTP_URL).username === '' && new URL(config.SMTP_URL).password === ''),
    {
      error: 'a login in SMTP_URL needs TLS (SMTP_REQUIRE_TLS)',
      path: ['SMTP_URL'],
    },
  );

/**
 * The email provider the configuration chooses, the one place that decides it (docs/adr/0048):
 * Resend when its key is set, SMTP otherwise.
 */
export function emailProvider(
  config: Pick<z.output<typeof serviceConfig>, 'RESEND_API_KEY' | 'SMTP_URL' | 'SMTP_REQUIRE_TLS'>,
): EmailProvider {
  if (config.RESEND_API_KEY !== undefined) {
    return { name: 'resend', apiKey: config.RESEND_API_KEY };
  }
  // The schema refuses a configuration without both.
  if (config.SMTP_URL === undefined) throw new Error('no email provider is configured');
  return { name: 'smtp', url: config.SMTP_URL, requireTls: config.SMTP_REQUIRE_TLS };
}

/** Environment of the migration step, which runs before the service starts (src/migrate.ts). */
export const migrationConfig = z.object({
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The migrator role (`<name>_migrator`), which owns the schema. */
  MIGRATION_DATABASE_URL: postgresUrl,
});
