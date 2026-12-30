// `pnpm web:dev|web:start|web:e2e`: runs a script of apps/web with the environment of the local
// infrastructure (web-env.ts), after starting the services it calls (local-services.ts). For e2e it
// also provisions the fictional test tenants (e2e-fixtures.ts). Start the infrastructure first:
// `pnpm infra:up`.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { composeContext, ENV_FILE } from '../infra/compose.ts';
import { withoutResend } from '../infra/email-provider.ts';
import { readEnvFile } from '../infra/env-file.ts';
import { applyRealmEmail } from '../infra/keycloak-realm.ts';
import { createSignupUser, provisionE2eTenants } from './e2e-fixtures.ts';
import { startFakeSentry } from './fake-sentry.ts';
import { localServiceUrls, localTelemetryEnv, startLocalServices } from './local-services.ts';
import { e2eEnv, errorReportingEnv, webEnv } from './web-env.ts';

/** Scripts of apps/web to run, in order, for each command. */
const SCRIPTS = { dev: ['dev'], start: ['build', 'start'], e2e: ['test:e2e'] } as const;

function isCommand(value: string | undefined): value is keyof typeof SCRIPTS {
  return value !== undefined && Object.hasOwn(SCRIPTS, value);
}

const command = process.argv[2];
if (!isCommand(command)) {
  console.error('Usage: web-cli.ts dev|start|e2e');
  process.exit(2);
}
const context = composeContext();
const personal = readEnvFile(path.join(context.root, ENV_FILE));
// The end-to-end tests read their emails in Mailpit, never through a real provider (docs/adr/0048).
const dotenv = command === 'e2e' ? withoutResend(personal) : personal;
// Error reporting (docs/adr/0027): the developer's own DSN for dev and start; the end-to-end tests
// report to a fake Sentry on this machine, never to a real project, and read what arrived.
const fakeSentry = command === 'e2e' ? await startFakeSentry() : undefined;
const errorReporting =
  fakeSentry === undefined
    ? errorReportingEnv(dotenv)
    : { SENTRY_DSN: fakeSentry.dsn, SENTRY_ENVIRONMENT: 'e2e', SENTRY_RELEASE: '' };
const env: Record<string, string | undefined> = {
  ...process.env,
  ...webEnv(context, dotenv),
  ...localServiceUrls(context),
  ...localTelemetryEnv('web', context),
  ...errorReporting,
  ...(command === 'e2e' ? e2eEnv(context, dotenv) : {}),
  ...(fakeSentry === undefined ? {} : { E2E_SENTRY_RECEIVED_URL: fakeSentry.receivedUrl }),
};

let status = 1;
try {
  // Keycloak sends through the same provider as the notification service, also after the last run
  // chose another one.
  if (applyRealmEmail(context, dotenv) !== 0) {
    throw new Error('Applying the mail server to the realm failed. Is `pnpm infra:up` done?');
  }
  const services = await startLocalServices(context, dotenv, errorReporting);
  const stop = (): void => {
    services.stop();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    // The tests learn the tenants' ids (not secret) to act as an operator would.
    if (command === 'e2e') {
      env['E2E_TENANT_IDS'] = JSON.stringify(await provisionE2eTenants(context, dotenv));
      // A new user without a tenant, for the self-service test (docs/adr/0039).
      env['E2E_SIGNUP_USER'] = createSignupUser(context, dotenv);
      // And one whose password a test changes (docs/adr/0050).
      env['E2E_PASSWORD_USER'] = createSignupUser(context, dotenv, 'password');
      // And one who sets up two-factor authentication (docs/adr/0053).
      env['E2E_TWO_FACTOR_USER'] = createSignupUser(context, dotenv, 'two-factor');
    }
    console.log(`Web app: http://localhost:${String(context.ports.WEB_PORT)}`);
    // Fixed command lines (no user input), run through the shell so pnpm resolves on Windows too.
    const commandLine = SCRIPTS[command]
      .map((script) => `pnpm --filter @workspace/web run ${script}`)
      .join(' && ');
    // Not spawnSync: this process keeps serving the fake Sentry while the tests run.
    status = await new Promise<number>((resolve) => {
      const child = spawn(commandLine, { cwd: context.root, env, stdio: 'inherit', shell: true });
      child.on('error', () => {
        resolve(1);
      });
      child.on('close', (code) => {
        resolve(code ?? 1);
      });
    });
  } finally {
    stop();
    await fakeSentry?.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
}
process.exit(status);
