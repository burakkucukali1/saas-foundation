// Composition root: the only place that knows every layer. It reads the configuration, builds the
// adapters, hands them to the use cases and starts the server. Start it with the telemetry preload:
//   node --import @workspace/telemetry/register src/main.ts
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
import { startServer } from '@workspace/http';
import { createLogger } from '@workspace/logger';
import { startOutboxRelay } from '@workspace/messaging';
import { shutdownTelemetry } from '@workspace/telemetry';
import { invitationUseCases } from './application/invitations.ts';
import { memberUseCases } from './application/members.ts';
import { operatorUseCases } from './application/operator.ts';
import { tenantUseCases } from './application/tenants.ts';
import { SERVICE_NAME, serviceConfig } from './config.ts';
import { httpInvitationMailer } from './infrastructure/http-invitation-mailer.ts';
import { httpMemberChecks } from './infrastructure/http-member-checks.ts';
import { invitationSecrets } from './infrastructure/invitation-secrets.ts';
import { postgresInvitationStore } from './infrastructure/postgres-invitation-store.ts';
import { postgresMemberStore } from './infrastructure/postgres-member-store.ts';
import { postgresOperatorDirectory } from './infrastructure/postgres-operator-directory.ts';
import { postgresTenantDirectory } from './infrastructure/postgres-tenant-directory.ts';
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

// Publishes the membership events the member API (and the provisioning CLI) wrote to the outbox
// (docs/adr/0012, 0024).
const relay = startOutboxRelay({
  pool,
  service: SERVICE_NAME,
  broker: { url: config.RABBITMQ_URL },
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

// This service's own identity, for what only it may ask (docs/adr/0034).
const serviceTokens = clientCredentialsTokens({
  issuer: config.OIDC_ISSUER,
  clientId: serviceClientId(SERVICE_NAME),
  clientSecret: config.SERVICE_CLIENT_SECRET,
});
const checks = httpMemberChecks({
  accessUrl: config.ACCESS_URL,
  entitlementUrl: config.ENTITLEMENT_URL,
  serviceTokens,
});
const clock = (): Date => new Date();

const app = createServiceApp({
  logger,
  tenants: tenantUseCases({ tenants: postgresTenantDirectory(pool) }),
  members: memberUseCases({ store: postgresMemberStore(pool), checks, clock }),
  // Members join by invitation; the notification service sends its email (docs/adr/0035).
  invitations: invitationUseCases({
    store: postgresInvitationStore(pool),
    checks,
    secrets: invitationSecrets,
    mailer: httpInvitationMailer({ notificationUrl: config.NOTIFICATION_URL, serviceTokens }),
    acceptUrl: (token) => {
      const url = new URL(config.INVITATION_URL);
      url.searchParams.set('token', token);
      return url.toString();
    },
    clock,
  }),
  // The operator's reads, each recorded for the tenants it shows (docs/adr/0038).
  operator: operatorUseCases({ directory: postgresOperatorDirectory(pool), clock }),
  access,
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
    await invalidation.stop();
    await relay.stop();
    await pool.end();
    await shutdownTelemetry();
  },
});
