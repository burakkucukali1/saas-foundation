import { issuerUrl } from '@workspace/auth';
import { accessUrl } from '@workspace/authz';
import { port } from '@workspace/config';
import { LOG_LEVELS } from '@workspace/logger';
import { z } from 'zod';

/** Service name: database `<name>`, roles `<name>_migrator` and `<name>_app`, telemetry service name. */
export const SERVICE_NAME = 'billing';

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

/** Where the fake payment provider may run: on a developer's machine and in tests only. */
const FAKE_PROVIDER_ENVIRONMENTS: ReadonlySet<string> = new Set(['development', 'test']);

/** Environment of the running service. Connection strings carry passwords: never log them. */
export const serviceConfig = z
  .object({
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
    /**
     * The payment provider (docs/adr/0037). `none`: billing only shows what it has and starts nothing.
     * `fake`: a provider in memory with its own hosted pages, for development and the end-to-end
     * tests; only with NODE_ENV development or test. `stripe`: reads its own settings (src/infrastructure/stripe/).
     */
    BILLING_PROVIDER: z.enum(['none', 'fake', 'stripe']).default('none'),
    /** The web app's origin, such as `https://app.example.com`: every return URL starts with it. */
    WEB_APP_ORIGIN: z.url({ protocol: /^https?$/ }).transform((value) => new URL(value).origin),
    /**
     * Where browsers reach this service, such as `http://localhost:3008`: the fake provider's hosted
     * pages are served here. Only the fake provider uses it.
     */
    BILLING_PUBLIC_URL: z
      .url({ protocol: /^https?$/ })
      .transform((value) => new URL(value).origin)
      .optional(),
    NODE_ENV: z.string().optional(),
  })
  .check((context) => {
    const { BILLING_PROVIDER, BILLING_PUBLIC_URL, NODE_ENV } = context.value;
    // Allowed, not refused: an environment named anything else (staging, a typo, none) gets no
    // provider that hands out paid plans for nothing.
    if (BILLING_PROVIDER === 'fake' && !FAKE_PROVIDER_ENVIRONMENTS.has(NODE_ENV ?? '')) {
      context.issues.push({
        code: 'custom',
        path: ['BILLING_PROVIDER'],
        message: 'The fake payment provider needs NODE_ENV development or test.',
        input: BILLING_PROVIDER,
      });
    }
    if (BILLING_PROVIDER === 'fake' && BILLING_PUBLIC_URL === undefined) {
      context.issues.push({
        code: 'custom',
        path: ['BILLING_PUBLIC_URL'],
        message: 'The fake payment provider needs the URL its hosted pages are served at.',
        input: BILLING_PUBLIC_URL,
      });
    }
  });

/** Environment of the migration step, which runs before the service starts (src/migrate.ts). */
export const migrationConfig = z.object({
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The migrator role (`<name>_migrator`), which owns the schema. */
  MIGRATION_DATABASE_URL: postgresUrl,
});
