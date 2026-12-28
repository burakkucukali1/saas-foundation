// Composition root: the only place that knows every layer. It reads the configuration, builds the
// adapters, hands them to the use cases and starts the server. Start it with the telemetry preload:
//   node --import @workspace/telemetry/register src/main.ts
// Entitlement data is control-plane data: one database for every tenant, pool or silo, so the
// service has no placement consumer and no silo pools (docs/adr/0019).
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
import { startConsumer, startOutboxRelay } from '@workspace/messaging';
import { shutdownTelemetry } from '@workspace/telemetry';
import { entitlementUseCases } from './application/entitlements.ts';
import { membershipUseCases } from './application/memberships.ts';
import { subscriptionUseCases } from './application/subscriptions.ts';
import { tenantUseCases } from './application/tenants.ts';
import { SERVICE_NAME, serviceConfig } from './config.ts';
import { postgresEntitlementStore } from './infrastructure/postgres-entitlement-store.ts';
import { postgresMembershipWriter } from './infrastructure/postgres-membership-writer.ts';
import { postgresSubscriptionWriter } from './infrastructure/postgres-subscription-writer.ts';
import { postgresTenantWriter } from './infrastructure/postgres-tenant-writer.ts';
import { createServiceApp } from './presentation/http/app.ts';
import {
  MEMBERSHIP_CONSUMER,
  membershipHandlers,
} from './presentation/messaging/membership-handlers.ts';
import {
  SUBSCRIPTION_CONSUMER,
  subscriptionHandlers,
} from './presentation/messaging/subscription-handlers.ts';
import { TENANT_CONSUMER, tenantHandlers } from './presentation/messaging/tenant-handlers.ts';

const config = loadConfigOrExit(serviceConfig);
const logger = createLogger({ name: SERVICE_NAME, level: config.LOG_LEVEL });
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

// Publishes the events the use cases (and the operator CLI) wrote to the outbox (docs/adr/0012).
const relay = startOutboxRelay({
  pool,
  service: SERVICE_NAME,
  broker: { url: config.RABBITMQ_URL },
  logger,
});

// Keeps the members gauge as the tenancy service adds and removes members (docs/adr/0015, 0019).
const clock = (): Date => new Date();
const memberships = startConsumer({
  pool,
  service: SERVICE_NAME,
  name: MEMBERSHIP_CONSUMER,
  broker: { url: config.RABBITMQ_URL },
  logger,
  handlers: membershipHandlers(membershipUseCases({ clock }), postgresMembershipWriter),
});

// Puts tenants on the plan their subscription pays for, as the billing service reports it
// (docs/adr/0037).
const subscriptions = startConsumer({
  pool,
  service: SERVICE_NAME,
  name: SUBSCRIPTION_CONSUMER,
  broker: { url: config.RABBITMQ_URL },
  logger,
  handlers: subscriptionHandlers(subscriptionUseCases({ clock }), postgresSubscriptionWriter),
});

// Starts a tenant a user made for themselves on the self-service plan (docs/adr/0039).
const tenants = startConsumer({
  pool,
  service: SERVICE_NAME,
  name: TENANT_CONSUMER,
  broker: { url: config.RABBITMQ_URL },
  logger,
  handlers: tenantHandlers(tenantUseCases(), postgresTenantWriter),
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
  entitlements: entitlementUseCases({ store: postgresEntitlementStore(pool), clock }),
  verifier: createAccessTokenVerifier({
    issuer: config.OIDC_ISSUER,
    audience: config.TOKEN_AUDIENCE,
  }),
  access,
  readiness: { database: databaseReadiness(pool), rowSecurity: rowSecurityReadiness(pool) },
});

await startServer({
  app,
  port: config.PORT,
  host: config.HOST,
  logger,
  signals: ['SIGTERM', 'SIGINT'],
  onShutdown: async () => {
    await invalidation.stop();
    await memberships.stop();
    await subscriptions.stop();
    await tenants.stop();
    await relay.stop();
    await pool.end();
    await shutdownTelemetry();
  },
});
