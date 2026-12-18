// The operator CLI (docs/adr/0019): puts a tenant on a plan of the catalog. The start of the admin
// console (CLI first); billing will drive the same use case later. An operator tool:
//   node src/cli.ts plan assign --tenant <tenant id> --plan <plan>
// It needs DATABASE_URL only (the app role). It writes the plan and its event in one transaction;
// the running service's outbox relay publishes the event. It prints the result as one JSON line.
// Exit codes: 0 done, 1 failed, 2 refused (usage, or a plan the catalog does not have).
import { loadConfigOrExit } from '@workspace/config';
import { createPool, rowSecurityHoldsAtStartup } from '@workspace/db';
import { createLogger, redactString } from '@workspace/logger';
import { randomUUID } from 'node:crypto';
import { entitlementUseCases, UnknownPlanError } from './application/entitlements.ts';
import { cliConfig, SERVICE_NAME } from './config.ts';
import { postgresEntitlementStore } from './infrastructure/postgres-entitlement-store.ts';
import { parsePlanCommand, UsageError } from './presentation/cli/plan-command.ts';

const config = loadConfigOrExit(cliConfig);
// Logs go to stderr: stdout carries only the result.
const logger = createLogger({
  name: `${SERVICE_NAME}-cli`,
  level: config.LOG_LEVEL,
  destination: process.stderr,
});

let command;
try {
  command = parsePlanCommand(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Invalid input.'}\n`);
  process.exit(2);
}

const pool = createPool({
  connectionString: config.DATABASE_URL,
  applicationName: `${SERVICE_NAME}-cli`,
  logger,
});
try {
  if (!(await rowSecurityHoldsAtStartup(pool, logger))) {
    throw new Error('Row-level security does not hold in the entitlement database.');
  }
  const entitlements = entitlementUseCases({
    store: postgresEntitlementStore(pool),
    clock: () => new Date(),
  });
  try {
    const result = await entitlements.assignPlan(command.tenantId, command.plan, randomUUID());
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    const refused = error instanceof UsageError || error instanceof UnknownPlanError;
    const message = error instanceof Error ? error.message : 'The plan was not assigned.';
    process.stderr.write(`${redactString(message)}\n`);
    logger.error({ err: error }, 'plan assignment did not finish');
    process.exitCode = refused ? 2 : 1;
  }
} catch (error) {
  logger.error({ err: error }, 'the CLI could not start');
  process.exitCode = 1;
} finally {
  await pool.end();
}
