// Composition root: the only place that knows every layer. It reads the configuration, builds the
// adapters, hands them to the use cases and starts the server. Start it with the telemetry preload:
//   node --import @workspace/telemetry/register src/main.ts
// Notifications are control-plane data: one database for every tenant, pool or silo, so the service
// has no placement consumer and no silo pools. It publishes no events, so it has no outbox relay
// (docs/adr/0021).
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  clientCredentialsTokens,
  createAccessTokenVerifier,
  serviceClientId,
} from '@workspace/auth';
import { createAccessClient, startDecisionCacheInvalidation } from '@workspace/authz';
import { loadConfigOrExit } from '@workspace/config';
import {
  createPool,
  databaseReadiness,
  rowSecurityHoldsAtStartup,
  rowSecurityReadiness,
} from '@workspace/db';
import { NOTIFIER_SERVICE } from '@workspace/contracts';
import { readTokens } from '@workspace/design-tokens';
import { startServer } from '@workspace/http';
import { createLogger } from '@workspace/logger';
import { startConsumer } from '@workspace/messaging';
import { shutdownTelemetry } from '@workspace/telemetry';
import { invitationEmails } from './application/invitation-emails.ts';
import { dispatchDue, notificationUseCases } from './application/notifications.ts';
import { passwordResetEmails } from './application/password-reset-emails.ts';
import { securityNotices } from './application/security-notices.ts';
import { dispatchSystemEmails, systemEmails } from './application/system-emails.ts';
import { unsubscribeByLink, unsubscribeLinks } from './application/unsubscribe.ts';
import { emailProvider, SERVICE_NAME, serviceConfig } from './config.ts';
import { accessReaders } from './infrastructure/access-readers.ts';
import { createEmailSender } from './infrastructure/email-provider.ts';
import {
  keycloakAccountChanges,
  keycloakAccountContacts,
} from './infrastructure/keycloak-account-changes.ts';
import { keycloakPasswordResetSender } from './infrastructure/keycloak-password-reset.ts';
import {
  postgresDeliveryQueue,
  postgresNotificationInbox,
  postgresNotificationStore,
} from './infrastructure/postgres-notifications.ts';
import {
  postgresDirectEmailLog,
  postgresPasswordResetLog,
  postgresSecurityNoticeLog,
  postgresSystemEmailQueue,
} from './infrastructure/postgres-system-emails.ts';
import { hmacUnsubscribeTokens } from './infrastructure/unsubscribe-tokens.ts';
import { createServiceApp } from './presentation/http/app.ts';
import { startEmailDispatcher } from './presentation/jobs/email-dispatcher.ts';
import { startSecurityNotices } from './presentation/jobs/security-notices.ts';
import {
  ACCESS_CHANGES_CONSUMER,
  accessChangeHandlers,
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
const store = postgresNotificationStore(pool);
const notifications = notificationUseCases({
  store,
  // With a client for the platform's APIs alone (docs/adr/0069).
  readersAmong: accessReaders({
    baseUrl: config.ACCESS_URL,
    tokens: clientCredentialsTokens({
      issuer: config.OIDC_ISSUER,
      clientId: serviceClientId(NOTIFIER_SERVICE),
      clientSecret: config.NOTIFIER_CLIENT_SECRET,
    }),
  }),
  clock,
});

// Notifications from the entitlement service's events; subscriptions end with the tenancy service's
// member.removed (docs/adr/0012, 0021) and with the right to read them (access's events, 0069). Without the broker the service still serves.
const consumer = startConsumer({
  pool,
  service: SERVICE_NAME,
  name: NOTIFICATION_CONSUMER,
  broker: { url: config.RABBITMQ_URL },
  logger,
  handlers: notificationHandlers(notifications, postgresNotificationInbox),
});
const accessChanges = startConsumer({
  ...ACCESS_CHANGES_CONSUMER,
  pool,
  service: SERVICE_NAME,
  broker: { url: config.RABBITMQ_URL },
  logger,
  handlers: accessChangeHandlers(notifications, postgresNotificationInbox),
});

// The email provider: Resend when its key is set, SMTP otherwise (docs/adr/0048).
const provider = emailProvider(config);
logger.info({ emailProvider: provider.name }, 'email provider');
const sender = createEmailSender(provider, {
  from: config.EMAIL_FROM,
  brand: { productName: config.EMAIL_PRODUCT_NAME, tokens: readTokens() },
});

// Sends the queued emails and keeps their state: one loop per queue, so neither holds up the
// other. Without the provider the emails are tried again later and, after the last attempt, kept as
// failed (docs/adr/0021).
const unsubscribeTokens = hmacUnsubscribeTokens(config.UNSUBSCRIBE_SECRET);
const links = unsubscribeLinks({
  tokens: unsubscribeTokens,
  webAppOrigin: config.WEB_APP_ORIGIN,
});
const deliveries = postgresDeliveryQueue(pool);
const systemQueue = postgresSystemEmailQueue(pool);
const dispatchers = [
  () => dispatchDue({ queue: deliveries, sender, clock, links }),
  () => dispatchSystemEmails({ queue: systemQueue, sender, clock }),
].map((round) =>
  startEmailDispatcher({ round, intervalMs: config.EMAIL_DISPATCH_INTERVAL_MS, logger }),
);

// The service's own identity at Keycloak's Admin REST API (docs/adr/0050, 0053).
const identityProvider = {
  issuer: config.OIDC_ISSUER,
  tokens: clientCredentialsTokens({
    issuer: config.OIDC_ISSUER,
    clientId: serviceClientId(SERVICE_NAME),
    clientSecret: config.SERVICE_CLIENT_SECRET,
  }),
};

// Emails about changes of a user's second factor, from Keycloak's own records (docs/adr/0053).
const noticeRounds = startSecurityNotices({
  notices: securityNotices({
    changes: keycloakAccountChanges(identityProvider),
    contacts: keycloakAccountContacts(identityProvider),
    log: postgresSecurityNoticeLog(pool),
    clock,
  }),
  intervalMs: config.ACCOUNT_CHANGES_INTERVAL_MS,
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

/** An email's outcome that could not be recorded: the email's own result stands. */
const onLogFailure = (error: unknown): void => {
  logger.warn(
    { error: error instanceof Error ? error.name : 'unknown' },
    'the outcome of an email could not be recorded',
  );
};

const app = createServiceApp({
  logger,
  notifications,
  // Sent while the tenancy service waits; its link is never stored (docs/adr/0035).
  invitationEmails: invitationEmails({
    sender,
    log: postgresDirectEmailLog(pool),
    clock,
    newId: randomUUID,
    sleep: (ms) => sleep(ms),
    onLogFailure,
  }),
  // Keycloak makes the link and sends the email; this service limits and records it (docs/adr/0050).
  passwordResets: passwordResetEmails({
    sender: keycloakPasswordResetSender(identityProvider),
    log: postgresPasswordResetLog(pool),
    clock,
    newId: randomUUID,
    onLogFailure,
  }),
  systemEmails: systemEmails({ queue: systemQueue, clock, newId: randomUUID }),
  unsubscribeByLink: unsubscribeByLink({ tokens: unsubscribeTokens, store, clock }),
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
    await Promise.all([consumer.stop(), accessChanges.stop()]);
    await Promise.all([noticeRounds, ...dispatchers].map((rounds) => rounds.stop()));
    sender.close();
    await pool.end();
    await shutdownTelemetry();
  },
});
