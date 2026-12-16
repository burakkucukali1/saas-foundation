// Composition root: the only place that knows every layer. It reads the configuration, builds the
// adapters, hands them to the use cases and starts the server. Start it with the telemetry preload:
//   node --import @workspace/telemetry/register src/main.ts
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
import { startConsumer, startOutboxRelay, type OutboxRelay } from '@workspace/messaging';
import { PLACEMENT_CONSUMER, placementHandlers, tenantPools } from '@workspace/tenancy';
import { shutdownTelemetry } from '@workspace/telemetry';
import type pg from 'pg';
import { noteUseCases } from './application/notes.ts';
import { SERVICE_NAME, serviceConfig } from './config.ts';
import { postgresNoteRepository } from './infrastructure/postgres-note-repository.ts';
import { createServiceApp } from './presentation/http/app.ts';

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

// Publishes the events the use cases wrote to the outbox (docs/adr/0012): one relay per database,
// since a silo tenant's events are in its own database's outbox.
const relayOf = (database: pg.Pool) =>
  startOutboxRelay({
    pool: database,
    service: SERVICE_NAME,
    broker: { url: config.RABBITMQ_URL },
    logger,
  });
const relays: OutboxRelay[] = [relayOf(pool)];

// Where each tenant's data lives (docs/adr/0015): learned from the tenancy service's events, and a
// pool per silo database opened when a silo tenant's request first needs it.
const placements = startConsumer({
  pool,
  service: SERVICE_NAME,
  name: PLACEMENT_CONSUMER,
  broker: { url: config.RABBITMQ_URL },
  logger,
  handlers: placementHandlers(),
});
const pools = tenantPools({
  pool,
  service: SERVICE_NAME,
  connectionString: config.DATABASE_URL,
  logger,
  onSiloPool: (silo) => relays.push(relayOf(silo)),
});
// Every silo database gets its pool and outbox relay now, not at its tenant's first request.
await pools.openSilos();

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
  notes: noteUseCases({
    notes: postgresNoteRepository(pools),
    clock: () => new Date(),
    newId: randomUUID,
  }),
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
    await placements.stop();
    await Promise.all(relays.map((relay) => relay.stop()));
    await pools.end();
    await pool.end();
    await shutdownTelemetry();
  },
});
