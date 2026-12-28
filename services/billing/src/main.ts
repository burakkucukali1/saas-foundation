// Composition root: the only place that knows every layer. It reads the configuration, builds the
// adapters, hands them to the use cases and starts the server. Start it with the telemetry preload:
//   node --import @workspace/telemetry/register src/main.ts
// Billing data is control-plane data: one database for every tenant, pool or silo, so the service
// has no placement consumer and no silo pools (docs/adr/0037, as entitlement in 0019).
import { randomUUID } from 'node:crypto';
import { createAccessTokenVerifier } from '@workspace/auth';
import { createAccessClient, startDecisionCacheInvalidation } from '@workspace/authz';
import { loadConfigOrExit } from '@workspace/config';
import {
  createPool,
  databaseReadiness,
  rowSecurityHoldsAtStartup,
  rowSecurityReadiness,
} from '@workspace/db';
import { startServer } from '@workspace/http';
import { createLogger } from '@workspace/logger';
import { startOutboxRelay } from '@workspace/messaging';
import { shutdownTelemetry } from '@workspace/telemetry';
import { billingUseCases } from './application/billing.ts';
import type { PaymentProvider } from './application/provider.ts';
import { SERVICE_NAME, serviceConfig } from './config.ts';
import {
  fakePaymentProvider,
  type FakePaymentProvider,
} from './infrastructure/fake/fake-provider.ts';
import { postgresBillingStore } from './infrastructure/postgres-billing-store.ts';
import { stripeConfig } from './infrastructure/stripe/config.ts';
import { stripePaymentProvider } from './infrastructure/stripe/stripe-provider.ts';
import { createServiceApp } from './presentation/http/app.ts';

const config = loadConfigOrExit(serviceConfig);
const logger = createLogger({ name: SERVICE_NAME, level: config.LOG_LEVEL });
const clock = (): Date => new Date();

// The payment provider (docs/adr/0037): none, the fake one or Stripe, whose settings are read only
// when it is chosen.
let fake: FakePaymentProvider | undefined;
let provider: PaymentProvider | undefined;
if (config.BILLING_PROVIDER === 'fake' && config.BILLING_PUBLIC_URL !== undefined) {
  fake = fakePaymentProvider({ publicUrl: config.BILLING_PUBLIC_URL, clock });
  provider = fake;
} else if (config.BILLING_PROVIDER === 'stripe') {
  provider = stripePaymentProvider(loadConfigOrExit(stripeConfig));
}

const pool = createPool({
  connectionString: config.DATABASE_URL,
  applicationName: `${SERVICE_NAME}-service`,
  logger,
});

// Refuse to start where the app role could read past row-level security (docs/adr/0010); the
// readiness check below keeps watching while the service runs.
if (!(await rowSecurityHoldsAtStartup(pool, logger))) {
  await pool.end();
  process.exit(1);
}

// Publishes the events the use cases wrote to the outbox (docs/adr/0012).
const relay = startOutboxRelay({
  pool,
  service: SERVICE_NAME,
  broker: { url: config.RABBITMQ_URL },
  logger,
});

const billing = billingUseCases({
  store: postgresBillingStore(pool),
  provider,
  webOrigin: config.WEB_APP_ORIGIN,
  clock,
});

// The fake provider delivers its webhooks in process, through the same verification as a real one.
fake?.onWebhook(async (body, signature) => {
  await billing.receiveWebhook(body, signature, randomUUID());
});

// Decisions of the access service, cached briefly and forgotten when its events say they changed
// (docs/adr/0013). Without the broker the service still serves; the cache then only expires.
const access = createAccessClient({ baseUrl: config.ACCESS_URL });
const invalidation = startDecisionCacheInvalidation({
  client: access,
  service: SERVICE_NAME,
  broker: { url: config.RABBITMQ_URL },
  logger,
});

const app = createServiceApp({
  logger,
  billing,
  ...(provider === undefined ? {} : { provider }),
  ...(fake === undefined ? {} : { fakePages: fake }),
  verifier: createAccessTokenVerifier({
    issuer: config.OIDC_ISSUER,
    audience: config.TOKEN_AUDIENCE,
  }),
  access,
  readiness: { database: databaseReadiness(pool), rowSecurity: rowSecurityReadiness(pool) },
});

logger.info({ provider: provider?.name ?? 'none' }, 'payment provider');

await startServer({
  app,
  port: config.PORT,
  host: config.HOST,
  logger,
  signals: ['SIGTERM', 'SIGINT'],
  onShutdown: async () => {
    await invalidation.stop();
    await relay.stop();
    await pool.end();
    await shutdownTelemetry();
  },
});
