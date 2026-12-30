// Composition root: the only place that knows every layer. It reads the configuration, builds the
// adapters, hands them to the use cases and starts the server. Start it with the telemetry preload:
//   node --import @workspace/telemetry/register src/main.ts
import { randomUUID } from 'node:crypto';
import { createAccessTokenVerifier } from '@workspace/auth';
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
import { accessUseCases } from './application/access.ts';
import { membershipUseCases } from './application/memberships.ts';
import { contractsCatalog } from './catalog.ts';
import { SERVICE_NAME, serviceConfig } from './config.ts';
import { postgresAccessStore } from './infrastructure/postgres-access-store.ts';
import { postgresMembershipWriter } from './infrastructure/postgres-membership-writer.ts';
import { createServiceApp } from './presentation/http/app.ts';
import {
  MEMBERSHIP_CONSUMER,
  membershipHandlers,
} from './presentation/messaging/membership-handlers.ts';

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

// Publishes the events the use cases wrote to the outbox (docs/adr/0012): they make every service
// forget the cached decisions a change affects (docs/adr/0013).
const relay = startOutboxRelay({
  pool,
  service: SERVICE_NAME,
  broker: { url: config.RABBITMQ_URL },
  logger,
});

// Gives and takes away roles as the tenancy service adds and removes members (docs/adr/0015).
const consumer = startConsumer({
  pool,
  service: SERVICE_NAME,
  name: MEMBERSHIP_CONSUMER,
  broker: { url: config.RABBITMQ_URL },
  logger,
  handlers: membershipHandlers(
    membershipUseCases({
      catalog: contractsCatalog,
      clock: () => new Date(),
      newId: randomUUID,
    }),
    postgresMembershipWriter,
  ),
});

const app = createServiceApp({
  logger,
  access: accessUseCases({
    store: postgresAccessStore(pool),
    catalog: contractsCatalog,
    clock: () => new Date(),
    newId: randomUUID,
  }),
  verifier: createAccessTokenVerifier({
    issuer: config.OIDC_ISSUER,
    audience: config.TOKEN_AUDIENCE,
  }),
  readiness: { database: databaseReadiness(pool), rowSecurity: rowSecurityReadiness(pool) },
});

await startServer({
  app,
  port: config.PORT,
  host: config.HOST,
  logger,
  signals: ['SIGTERM', 'SIGINT'],
  onShutdown: async () => {
    await consumer.stop();
    await relay.stop();
    await pool.end();
    await shutdownTelemetry();
  },
});
