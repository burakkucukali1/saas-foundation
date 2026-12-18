import { issuerUrl } from '@workspace/auth';
import { accessUrl } from '@workspace/authz';
import { port } from '@workspace/config';
import { LOG_LEVELS } from '@workspace/logger';
import { z } from 'zod';

/** Service name: database `<name>`, roles `<name>_migrator` and `<name>_app`, telemetry service name. */
export const SERVICE_NAME = 'entitlement';

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

/** Environment of the running service. Connection strings carry passwords: never log them. */
export const serviceConfig = z.object({
  PORT: port().default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The app role (`<name>_app`): DML only. */
  DATABASE_URL: postgresUrl,
  /**
   * The service's broker user (`<name>`, infra/rabbitmq): publishes the outbox's events. The service
   * starts and serves without the broker; the events wait in the outbox until it is back.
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
});

/** Environment of the operator CLI (src/cli.ts): the app role, like the service. */
export const cliConfig = z.object({
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  DATABASE_URL: postgresUrl,
});

/** Environment of the migration step, which runs before the service starts (src/migrate.ts). */
export const migrationConfig = z.object({
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The migrator role (`<name>_migrator`), which owns the schema. */
  MIGRATION_DATABASE_URL: postgresUrl,
});
