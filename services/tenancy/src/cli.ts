// The provisioning CLI, the orchestrator of the provisioning saga (docs/adr/0015). An operator tool:
//   node src/cli.ts tenant create --slug <slug> --name <name> --owner <user id> [--placement pool|silo]
// From the repository root, `pnpm cli tenant create ...` runs it against the local infrastructure.
// It prints the result as one JSON line. Exit codes: 0 done, 1 failed (rolled back where it started),
// 2 refused (usage, rules, conflict, or another run in progress).
import { randomUUID } from 'node:crypto';
import { loadConfigOrExit } from '@workspace/config';
import { createPool, rowSecurityHoldsAtStartup } from '@workspace/db';
import { createLogger, redactString } from '@workspace/logger';
import { startOutboxRelay, type OutboxRelay } from '@workspace/messaging';
import type pg from 'pg';
import {
  ProvisioningConflictError,
  ProvisioningInProgressError,
  provisioningUseCases,
} from './application/provisioning.ts';
import { provisioningConfig, SERVICE_NAME, siloServices } from './config.ts';
import { ProvisioningRuleError } from './domain/provisioning.ts';
import { brokerOwnerConfirmations } from './infrastructure/broker-owner-confirmations.ts';
import { postgresProvisioningStore } from './infrastructure/postgres-provisioning-store.ts';
import { postgresSiloDatabases } from './infrastructure/postgres-silo-databases.ts';
import { parseTenantCommand, UsageError } from './presentation/cli/tenant-command.ts';

function refuse(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const config = loadConfigOrExit(provisioningConfig);
// Logs go to stderr: stdout carries only the result.
const logger = createLogger({
  name: `${SERVICE_NAME}-provisioning`,
  level: config.LOG_LEVEL,
  destination: process.stderr,
});

let request;
let services;
try {
  request = parseTenantCommand(process.argv.slice(2));
  services = siloServices(config, process.env);
} catch (error) {
  refuse(error instanceof Error ? error.message : 'Invalid input.');
}
const adminUrl = config.ADMIN_DATABASE_URL;
if (request.placement === 'silo' && (adminUrl === undefined || services.length === 0)) {
  refuse('A silo tenant needs ADMIN_DATABASE_URL and at least one service in SILO_SERVICES.');
}

/** Publishes what is in the outbox now; what it cannot publish waits for the next run. */
async function drain(relay: OutboxRelay): Promise<void> {
  try {
    while ((await relay.publishPending()) > 0);
  } catch (error) {
    logger.warn({ err: error }, 'events wait in the outbox for the next run');
  }
}

const pool = createPool({
  connectionString: config.DATABASE_URL,
  applicationName: `${SERVICE_NAME}-provisioning`,
  logger,
});
let admin: pg.Pool | undefined;
let relay: OutboxRelay | undefined;
let closeConfirmations: (() => Promise<void>) | undefined;
try {
  if (!(await rowSecurityHoldsAtStartup(pool, logger))) {
    throw new Error('Row-level security does not hold in the tenancy database.');
  }
  admin =
    adminUrl === undefined
      ? undefined
      : createPool({ connectionString: adminUrl, applicationName: 'tenancy-provisioning', logger });
  // Listen for the access service's answers before anything is published.
  const confirmations = await brokerOwnerConfirmations({
    url: config.RABBITMQ_URL,
    timeoutMs: config.OWNER_CONFIRMATION_TIMEOUT_MS,
    logger,
  });
  closeConfirmations = () => confirmations.close();
  relay = startOutboxRelay({
    pool,
    service: SERVICE_NAME,
    broker: { url: config.RABBITMQ_URL },
    logger,
    pollIntervalMs: 100,
  });
  const provisioning = provisioningUseCases({
    store: postgresProvisioningStore(pool),
    silos:
      admin === undefined || adminUrl === undefined
        ? { create: () => Promise.resolve([]), drop: () => Promise.resolve() }
        : postgresSiloDatabases({ admin, adminUrl, services, logger }),
    confirmations,
    clock: () => new Date(),
    newId: randomUUID,
  });
  try {
    const result = await provisioning.provision(request);
    await drain(relay);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    await drain(relay);
    const refused =
      error instanceof UsageError ||
      error instanceof ProvisioningRuleError ||
      error instanceof ProvisioningConflictError ||
      error instanceof ProvisioningInProgressError;
    const message = error instanceof Error ? error.message : 'Provisioning failed.';
    process.stderr.write(`${redactString(message)}\n`);
    logger.error({ err: error }, 'provisioning did not finish');
    process.exitCode = refused ? 2 : 1;
  }
} catch (error) {
  logger.error({ err: error }, 'provisioning could not start');
  process.exitCode = 1;
} finally {
  await closeConfirmations?.().catch(() => undefined);
  await relay?.stop();
  await admin?.end();
  await pool.end();
}
