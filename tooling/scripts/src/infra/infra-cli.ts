// `pnpm infra:up|down|check|logs|reset` for the local infrastructure (infra/compose.yaml).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  assertGrafanaCloudStartable,
  compose,
  composeContext,
  ENV_EXAMPLE_FILE,
  ENV_FILE,
  isReady,
  parseComposePs,
  PROVISION_SCRIPT,
  RABBITMQ_PROVISION_SCRIPT,
} from './compose.ts';
import { readEnvFile, stopOnlyPlaceholders } from './env-file.ts';
import { localEmailProvider } from './email-provider.ts';
import {
  applyRealmAccounts,
  applyRealmEmail,
  applyRealmLook,
  applyServiceClients,
} from './keycloak-realm.ts';
import { applyTwoFactor } from './keycloak-two-factor.ts';
import { logsArgs } from './logs-args.ts';

const context = composeContext();
const command = process.argv[2];

function requireEnvFile(): void {
  if (!existsSync(path.join(context.root, ENV_FILE))) {
    console.error('No .env found. Run `pnpm env:init` first.');
    process.exit(1);
  }
}

/** Before starting the collector: a half-set Grafana Cloud export is a mistake (docs/adr/0028). */
function requireGrafanaCloudSetting(): void {
  try {
    assertGrafanaCloudStartable(context);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

/** Before starting anything: half a Resend setting is a mistake (docs/adr/0048). */
function requireEmailSetting(): void {
  try {
    localEmailProvider(readEnvFile(path.join(context.root, ENV_FILE)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

/** Values for keys that .env lacks yet, so that stopping works before `env:init` (never used). */
function stopOnly(): Readonly<Record<string, string>> {
  return stopOnlyPlaceholders(
    path.join(context.root, ENV_EXAMPLE_FILE),
    path.join(context.root, ENV_FILE),
  );
}

/**
 * The events exchange and one user per service (infra/rabbitmq/provision.sh, docs/adr/0012).
 * RabbitMQ has no first-start hook like PostgreSQL's, so this runs after every `up`; it is idempotent.
 */
function provisionRabbitMq(): number {
  return (
    compose(context, ['exec', '-T', 'rabbitmq', 'bash', RABBITMQ_PROVISION_SCRIPT]).status ?? 1
  );
}

function printEndpoints(): void {
  const p = context.ports;
  const rows = [
    ['PostgreSQL', `127.0.0.1:${p.POSTGRES_PORT}`],
    ['Redis', `127.0.0.1:${p.REDIS_PORT} (users admin, web)`],
    ['RabbitMQ AMQP', `127.0.0.1:${p.RABBITMQ_AMQP_PORT} (one user per service)`],
    ['RabbitMQ management', `http://127.0.0.1:${p.RABBITMQ_MANAGEMENT_PORT}`],
    ['Keycloak', `http://localhost:${p.KEYCLOAK_PORT} (realm ${context.config.name})`],
    [
      'Mailpit SMTP / UI',
      `127.0.0.1:${p.MAILPIT_SMTP_PORT} / http://127.0.0.1:${p.MAILPIT_UI_PORT}`,
    ],
    [
      'Email provider',
      `${localEmailProvider(readEnvFile(path.join(context.root, ENV_FILE))).name} (docs/adr/0048)`,
    ],
    ['OTLP gRPC / HTTP', `127.0.0.1:${p.OTEL_GRPC_PORT} / http://127.0.0.1:${p.OTEL_HTTP_PORT}`],
    ['Grafana', `http://127.0.0.1:${p.GRAFANA_PORT}`],
    ['Grafana Cloud export', context.grafanaCloud === true ? 'on (docs/adr/0028)' : 'off'],
  ];
  console.log('\nEndpoints (credentials are in .env):');
  for (const [label, value] of rows) console.log(`  ${(label ?? '').padEnd(20)} ${value ?? ''}`);
}

/** Polls until every service defined in compose.yaml is ready, or the timeout passes. */
async function check(timeoutSeconds: number): Promise<boolean> {
  const expected = compose(context, ['config', '--services'], { capture: true })
    .stdout.split(/\r?\n/)
    .filter((line) => line.trim() !== '');
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const states = parseComposePs(
      compose(context, ['ps', '--all', '--format', 'json'], { capture: true }).stdout,
    );
    const notReady = expected.filter((service) => {
      const state = states.find((candidate) => candidate.service === service);
      return state === undefined || !isReady(state);
    });
    if (notReady.length === 0) {
      for (const state of states) {
        console.log(`  ok  ${state.service.padEnd(16)} ${state.state} ${state.health}`.trimEnd());
      }
      return true;
    }
    if (Date.now() > deadline) {
      for (const service of notReady) {
        const state = states.find((candidate) => candidate.service === service);
        console.error(
          `  NOT READY  ${service.padEnd(16)} ${state === undefined ? 'missing' : `${state.state} ${state.health}`}`,
        );
      }
      return false;
    }
    await sleep(3000);
  }
}

switch (command) {
  case 'up': {
    requireEnvFile();
    requireGrafanaCloudSetting();
    requireEmailSetting();
    const result = compose(context, ['up', '--detach', '--wait', '--wait-timeout', '300']);
    if (result.status !== 0) {
      console.error('infra:up failed. Inspect with `pnpm infra:logs`.');
      process.exit(1);
    }
    if (provisionRabbitMq() !== 0) {
      console.error('RabbitMQ provisioning failed. Inspect with `pnpm infra:logs`.');
      process.exit(1);
    }
    // The realm file's themes and languages, also for a realm imported before (docs/adr/0026).
    if (applyRealmLook(context) !== 0) {
      console.error(
        'Applying the login theme to the realm failed. Inspect with `pnpm infra:logs`.',
      );
      process.exit(1);
    }
    const dotenv = readEnvFile(path.join(context.root, ENV_FILE));
    // The mail server Keycloak sends its own emails through (docs/adr/0048).
    if (applyRealmEmail(context, dotenv) !== 0) {
      console.error(
        'Applying the mail server to the realm failed. Inspect with `pnpm infra:logs`.',
      );
      process.exit(1);
    }
    // The services' own clients and their secrets from .env, likewise (docs/adr/0034).
    if (applyServiceClients(context, dotenv) !== 0) {
      console.error(
        "Applying the services' clients to the realm failed. Inspect with `pnpm infra:logs`.",
      );
      process.exit(1);
    }
    // The user profile and the users' client roles, likewise (docs/adr/0050).
    if (applyRealmAccounts(context) !== 0) {
      console.error(
        'Applying the user profile to the realm failed. Inspect with `pnpm infra:logs`.',
      );
      process.exit(1);
    }
    // Recovery codes, the limit on failed attempts and the account events, likewise (docs/adr/0053).
    if (applyTwoFactor(context) !== 0) {
      console.error(
        'Applying the two-factor settings to the realm failed. Inspect with `pnpm infra:logs`.',
      );
      process.exit(1);
    }
    printEndpoints();
    break;
  }
  case 'check': {
    requireEnvFile();
    const ok = await check(Number(process.argv[3] ?? '120'));
    console.log(ok ? 'infra:check OK' : 'infra:check FAILED');
    if (!ok) process.exitCode = 1;
    break;
  }
  case 'provision': {
    // Re-applies databases, roles, passwords and grants without deleting data (idempotent script).
    // `up` first recreates postgres if .env changed, so the container sees the current values.
    requireEnvFile();
    // The broker's users and permissions are re-applied the same way (docs/adr/0012).
    const up = compose(context, ['up', '--detach', '--wait', 'postgres', 'rabbitmq']);
    const run =
      up.status === 0 ? compose(context, ['exec', '-T', 'postgres', 'bash', PROVISION_SCRIPT]) : up;
    process.exitCode = run.status === 0 ? provisionRabbitMq() : (run.status ?? 1);
    break;
  }
  case 'down':
    process.exitCode = compose(context, ['down'], { env: stopOnly() }).status ?? 1;
    break;
  case 'logs':
    try {
      process.exitCode = compose(context, logsArgs(process.argv.slice(3))).status ?? 1;
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 2;
    }
    break;
  case 'reset':
    // Deletes the local data volumes of this project only (databases, broker, dashboards state).
    if (process.argv[3] !== '--yes') {
      console.error(
        'infra:reset deletes all local infrastructure data. Re-run with: pnpm infra:reset --yes',
      );
      process.exit(1);
    }
    process.exitCode = compose(context, ['down', '--volumes'], { env: stopOnly() }).status ?? 1;
    break;
  default:
    console.error(
      'Usage: infra-cli.ts up|down|check [timeoutSeconds]|logs [--full] [service ...]|reset --yes',
    );
    process.exitCode = 1;
}
