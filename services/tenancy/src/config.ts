import { port } from '@workspace/config';
import { LOG_LEVELS } from '@workspace/logger';
import { z } from 'zod';

/** Service name: database `<name>`, roles `<name>_migrator` and `<name>_app`, telemetry service name. */
export const SERVICE_NAME = 'tenancy';

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The issuer's keys are fetched from this URL: over plain http anyone on the path could swap them
 * and forge tokens, so https is required except on this machine. Tokens carry the issuer as an exact
 * string, so a query, fragment or credentials would never match and are refused up front.
 * The access stage moves this rule to a shared package when the template gets authentication.
 */
export const issuerUrl = z
  .url()
  .refine(
    (value) => {
      const url = URL.parse(value);
      return (
        url !== null &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)))
      );
    },
    { error: 'must use https (plain http only on localhost)' },
  )
  .refine(
    (value) => {
      const url = URL.parse(value);
      return (
        url !== null &&
        url.search === '' &&
        url.hash === '' &&
        url.username === '' &&
        url.password === ''
      );
    },
    { error: 'must not carry a query, fragment or credentials' },
  )
  .transform((value) => value.replace(/\/+$/, ''));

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
});

/** Environment of the migration step, which runs before the service starts (src/migrate.ts). */
export const migrationConfig = z.object({
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The migrator role (`<name>_migrator`), which owns the schema. */
  MIGRATION_DATABASE_URL: postgresUrl,
});
