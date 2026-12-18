// Composition root: the only place that knows every layer. It reads the configuration, builds the
// adapters, hands them to the use cases and starts the server. Start it with the telemetry preload:
//   node --import @workspace/telemetry/register src/main.ts
// Audit records are control-plane data: one database for every tenant, pool or silo, so the service
// has no placement consumer and no silo pools. It publishes no events, so it has no outbox relay
// (docs/adr/0020).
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
import { startConsumer } from '@workspace/messaging';
import { shutdownTelemetry } from '@workspace/telemetry';
import { auditUseCases } from './application/audit.ts';
import { SERVICE_NAME, serviceConfig } from './config.ts';
import { appendOnlyHoldsAtStartup, appendOnlyReadiness } from './infrastructure/append-only.ts';
import {
  postgresAuditAppender,
  postgresAuditReader,
} from './infrastructure/postgres-audit-records.ts';
import { createServiceApp } from './presentation/http/app.ts';
import { AUDIT_CONSUMER, auditHandlers } from './presentation/messaging/audit-handlers.ts';

const config = loadConfigOrExit(serviceConfig);
const logger = createLogger({ name: SERVICE_NAME, level: config.LOG_LEVEL });
const pool = createPool({
  connectionString: config.DATABASE_URL,
  applicationName: `${SERVICE_NAME}-service`,
  logger,
});

// Refuse to start where the app role could read past row-level security (docs/adr/0010); the
// readiness check below keeps watching while the service runs.
// Refuse to start, too, where audit records could be changed or removed (docs/adr/0020).
if (
  !(await rowSecurityHoldsAtStartup(pool, logger)) ||
  !(await appendOnlyHoldsAtStartup(pool, logger))
) {
  await pool.end();
  process.exit(1);
}

const audit = auditUseCases({ reader: postgresAuditReader(pool) });

// Records the foundation's events as they are published (docs/adr/0012, 0020). Without the broker
// the service still serves what it has recorded; the events wait in their queues.
const consumer = startConsumer({
  pool,
  service: SERVICE_NAME,
  name: AUDIT_CONSUMER,
  broker: { url: config.RABBITMQ_URL },
  logger,
  handlers: auditHandlers(audit, postgresAuditAppender),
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
  audit,
  verifier: createAccessTokenVerifier({
    issuer: config.OIDC_ISSUER,
    audience: config.TOKEN_AUDIENCE,
  }),
  access,
  readiness: {
    database: databaseReadiness(pool),
    rowSecurity: rowSecurityReadiness(pool),
    appendOnly: appendOnlyReadiness(pool),
  },
});

await startServer({
  app,
  port: config.PORT,
  host: config.HOST,
  logger,
  signals: ['SIGTERM', 'SIGINT'],
  onShutdown: async () => {
    await invalidation.stop();
    await consumer.stop();
    await pool.end();
    await shutdownTelemetry();
  },
});
