// Composition root: the only place that knows every layer. It reads the configuration, builds the
// adapters, hands them to the use cases and starts the server. Start it with the telemetry preload:
//   node --import @workspace/telemetry/register src/main.ts
// Notifications are control-plane data: one database for every tenant, pool or silo, so the service
// has no placement consumer and no silo pools. It publishes no events, so it has no outbox relay
// (docs/adr/0021).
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
import { invitationEmails } from './application/invitation-emails.ts';
import { welcomeEmails } from './application/welcome-emails.ts';
import { dispatchDue, notificationUseCases } from './application/notifications.ts';
import { SERVICE_NAME, serviceConfig } from './config.ts';
import {
  postgresDeliveryQueue,
  postgresNotificationInbox,
  postgresNotificationStore,
} from './infrastructure/postgres-notifications.ts';
import { smtpEmailSender } from './infrastructure/smtp-email-sender.ts';
import { createServiceApp } from './presentation/http/app.ts';
import { startEmailDispatcher } from './presentation/jobs/email-dispatcher.ts';
import {
  NOTIFICATION_CONSUMER,
  notificationHandlers,
} from './presentation/messaging/notification-handlers.ts';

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

const clock = (): Date => new Date();
const notifications = notificationUseCases({ store: postgresNotificationStore(pool), clock });

// Notifications from the entitlement service's events; subscriptions end with the tenancy service's
// member.removed (docs/adr/0012, 0021). Without the broker the service still serves.
const consumer = startConsumer({
  pool,
  service: SERVICE_NAME,
  name: NOTIFICATION_CONSUMER,
  broker: { url: config.RABBITMQ_URL },
  logger,
  handlers: notificationHandlers(notifications, postgresNotificationInbox),
});

// Sends the queued emails and keeps their state. Without the mail server the emails are tried again
// later and, after the last attempt, kept as failed (docs/adr/0021).
const sender = smtpEmailSender({
  url: config.SMTP_URL,
  requireTls: config.SMTP_REQUIRE_TLS,
  from: config.EMAIL_FROM,
});
const queue = postgresDeliveryQueue(pool);
const dispatcher = startEmailDispatcher({
  round: () => dispatchDue({ queue, sender, clock }),
  intervalMs: config.EMAIL_DISPATCH_INTERVAL_MS,
  logger,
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
  notifications,
  // Sent while the tenancy service waits, never stored (docs/adr/0035).
  invitationEmails: invitationEmails({ sender }),
  welcomeEmails: welcomeEmails({ sender }),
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
    await consumer.stop();
    await dispatcher.stop();
    sender.close();
    await pool.end();
    await shutdownTelemetry();
  },
});
