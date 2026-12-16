import { issuerUrl } from '@workspace/auth';
import { port } from '@workspace/config';
import { LOG_LEVELS } from '@workspace/logger';
import { z } from 'zod';

/** Service name: database `<name>`, roles `<name>_migrator` and `<name>_app`, telemetry service name. */
export const SERVICE_NAME = 'access';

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
  /**
   * The audience every accepted access token must contain. The services that ask for decisions
   * forward the user's token, so it is the same audience as theirs (docs/adr/0013).
   */
  TOKEN_AUDIENCE: z.string().min(1).default('api'),
});

/** Environment of the migration step, which runs before the service starts (src/migrate.ts). */
export const migrationConfig = z.object({
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The migrator role (`<name>_migrator`), which owns the schema. */
  MIGRATION_DATABASE_URL: postgresUrl,
});
