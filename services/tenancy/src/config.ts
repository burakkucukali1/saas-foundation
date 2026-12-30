import { issuerUrl } from '@workspace/auth';
import { accessUrl } from '@workspace/authz';
import { port } from '@workspace/config';
import { LOG_LEVELS } from '@workspace/logger';
import { z } from 'zod';
import { INVITATIONS_PER_DAY } from './domain/invitation.ts';

/** Service name: database `<name>`, roles `<name>_migrator` and `<name>_app`, telemetry service name. */
export const SERVICE_NAME = 'tenancy';

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

/** Environment of the running service. Connection strings carry passwords: never log them. */
export const serviceConfig = z.object({
  PORT: port().default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The app role (`<name>_app`): DML only. */
  DATABASE_URL: postgresUrl,
  /** `<keycloak>/realms/<realm>`: access tokens must carry exactly this issuer (docs/adr/0009). */
  OIDC_ISSUER: issuerUrl,
  /** The audience every accepted access token must contain. */
  TOKEN_AUDIENCE: z.string().min(1).default('api'),
  /**
   * The secret of this service's own Keycloak client, `tenancy-service` (client credentials only,
   * docs/adr/0034), for what only it may ask: the access service takes a member's removal, and the
   * notification service an invitation's email, from it alone. The client id is fixed, because the
   * other services recognize tenancy by it. Never log it.
   */
  SERVICE_CLIENT_SECRET: z.string().min(16),
  /**
   * The secret of the Keycloak client `directory-service` (docs/adr/0052), whose account may view the
   * realm's users: the member list reads names and addresses with it. Optional: without it members
   * are listed by their ids. A client of its own, so the token above, which other services see,
   * never carries that right. Never log it.
   */
  DIRECTORY_CLIENT_SECRET: z.string().min(16).optional(),
  /**
   * The service's broker user (`<name>`, infra/rabbitmq): publishes the outbox's membership events
   * and hears the access service's events for its decision cache. The service starts and serves
   * without the broker; the events wait in the outbox until it is back.
   */
  RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
  /**
   * How long a self-service request waits for the access service to confirm its owner
   * (docs/adr/0039); the provisioning saga is undone after that. The web app waits 45 s for the whole
   * request, and the welcome email may take 10 s after it, so at most 20 s.
   */
  OWNER_CONFIRMATION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(20_000).default(15_000),
  /**
   * How many invitations a tenant may make in 24 hours, withdrawn ones included (docs/adr/0039).
   * Local runs raise it: their database keeps the e2e tenants and their invitations between runs.
   */
  INVITATIONS_PER_DAY: z.coerce.number().int().min(1).max(10_000).default(INVITATIONS_PER_DAY),
  /**
   * The access service, such as `http://access:3000`: the member operations run only when it allows
   * the caller, and removing a member is reserved there first (docs/adr/0013, 0031). The caller's
   * token, and this service's own, are sent to it, so outside one private network use https.
   */
  ACCESS_URL: accessUrl,
  /**
   * The entitlement service, such as `http://entitlement:3000`: inviting a member asks it for the
   * plan's member limit, with the caller's token (docs/adr/0024, 0035). Outside one private network
   * use https.
   */
  ENTITLEMENT_URL: z.url({ protocol: /^https?$/ }),
  /**
   * The notification service, such as `http://notification:3000`: it sends the invitation emails,
   * asked with this service's own token (docs/adr/0035). Outside one private network use https.
   */
  NOTIFICATION_URL: z.url({ protocol: /^https?$/ }),
  /**
   * The web app's page that accepts an invitation, such as `https://app.example.test/invitations/accept`.
   * The emails link to it with the token as the `token` query parameter. https, except on localhost:
   * the link holds the invitation's secret.
   */
  INVITATION_URL: z
    .url({ protocol: /^https?$/ })
    .refine((value) => {
      const url = new URL(value);
      return (
        url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1'
      );
    }, 'must be https, except on localhost')
    .refine(
      (value) => new URL(value).search === '' && new URL(value).hash === '',
      'must have no query or fragment',
    )
    // Every email would carry the credentials.
    .refine((value) => {
      const url = new URL(value);
      return url.username === '' && url.password === '';
    }, 'must have no user name or password'),
});

/** Environment of the migration step, which runs before the service starts (src/migrate.ts). */
export const migrationConfig = z.object({
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The migrator role (`<name>_migrator`), which owns the schema. */
  MIGRATION_DATABASE_URL: postgresUrl,
});

const SILO_SERVICE_NAME = /^[a-z][a-z0-9]{1,29}$/;

/**
 * Environment of the provisioning CLI (src/cli.ts, docs/adr/0015). It writes through the app role,
 * like the service, and publishes the outbox's events itself. Connection strings carry passwords:
 * never log them.
 */
export const provisioningConfig = z.object({
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The app role (`<name>_app`). */
  DATABASE_URL: postgresUrl,
  /** The service's broker user (`<name>`): publishes the outbox and hears the access service's answers. */
  RABBITMQ_URL: z.url({ protocol: /^amqps?$/ }),
  /** How long to wait for the access service to confirm the owner. */
  OWNER_CONFIRMATION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(30_000),
  /**
   * Silo tenants only: a role that may create databases owned by the services' migrators (locally
   * the superuser), on the maintenance database `postgres`.
   */
  ADMIN_DATABASE_URL: postgresUrl.optional(),
  /**
   * Silo tenants only: the tenant-data services, as `name=migrations folder` separated by commas.
   * Each needs `<NAME>_MIGRATION_DATABASE_URL`, its migrator's connection string.
   */
  SILO_SERVICES: z.string().default(''),
});

export type ProvisioningConfig = z.output<typeof provisioningConfig>;

export interface SiloServiceConfig {
  readonly name: string;
  readonly migrations: string;
  readonly migrationUrl: string;
}

/** Parses SILO_SERVICES and the migrators' URLs; throws an Error that names the problem, never a value. */
export function siloServices(
  config: Pick<ProvisioningConfig, 'SILO_SERVICES'>,
  env: Readonly<Record<string, string | undefined>>,
): SiloServiceConfig[] {
  const services: SiloServiceConfig[] = [];
  for (const entry of config.SILO_SERVICES.split(',').map((item) => item.trim())) {
    if (entry === '') continue;
    const separator = entry.indexOf('=');
    const name = entry.slice(0, Math.max(separator, 0));
    const migrations = entry.slice(separator + 1).trim();
    if (separator < 1 || !SILO_SERVICE_NAME.test(name) || migrations === '') {
      throw new Error(
        'SILO_SERVICES must list `name=migrations folder` entries, separated by commas.',
      );
    }
    if (name === SERVICE_NAME || services.some((service) => service.name === name)) {
      throw new Error(`SILO_SERVICES names ${name} twice or names the tenancy service.`);
    }
    const variable = `${name.toUpperCase()}_MIGRATION_DATABASE_URL`;
    const parsed = postgresUrl.safeParse(env[variable]);
    if (!parsed.success) throw new Error(`${variable} must be a PostgreSQL connection string.`);
    services.push({ name, migrations, migrationUrl: parsed.data });
  }
  return services;
}
