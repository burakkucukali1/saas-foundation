// The services the web app calls (tenancy, access, entitlement, audit, notification and billing), and services
// made from the template that consume their events, run as local processes against the local infrastructure for
// `pnpm web:dev|web:start|web:e2e` (docs/adr/0016, 0017). Each is migrated, started, and waited for
// until /health/ready answers. Passwords come from .env and go to the child processes only, never to
// the output. Node built-ins only.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { ComposeContext } from '../infra/compose.ts';
import { localEmailProvider, notificationEmailEnv } from '../infra/email-provider.ts';
import type { PortName } from '../infra/ports.ts';

export interface LocalService {
  readonly name: string;
  /** Its folder, relative to the repository root. */
  readonly dir: string;
  readonly port: PortName;
  /** Settings of its own, besides those every service gets (localServiceEnv). */
  readonly env?: (
    context: Pick<ComposeContext, 'ports'>,
    dotenv: Readonly<Record<string, string>>,
  ) => Readonly<Record<string, string>>;
  /** Keys of .env its own settings read; missing ones stop the start with a hint. */
  readonly requires?: readonly string[];
}

export const LOCAL_SERVICES: readonly LocalService[] = [
  // First: it hears from the tenancy service's events who is a member, and an event sent before its
  // queue knows the event's type is lost (docs/adr/0057).
  { name: 'access', dir: 'services/access', port: 'ACCESS_PORT' },
  // Inviting a member asks the entitlement service for the plan's member limit (docs/adr/0024) and
  // has the notification service send the email, with tenancy's own identity, as removing a member
  // is reserved in the access service (docs/adr/0034, 0035). The link goes to the web app's page. It
  // reads members' names from Keycloak with a client of its own for that (docs/adr/0052).
  {
    name: 'tenancy',
    dir: 'services/tenancy',
    port: 'TENANCY_PORT',
    requires: ['TENANCY_CLIENT_SECRET', 'DIRECTORY_CLIENT_SECRET'],
    env: ({ ports }, dotenv) => ({
      ENTITLEMENT_URL: `http://127.0.0.1:${String(ports.ENTITLEMENT_PORT)}`,
      NOTIFICATION_URL: `http://127.0.0.1:${String(ports.NOTIFICATION_PORT)}`,
      INVITATION_URL: `http://localhost:${String(ports.WEB_PORT)}/invitations/accept`,
      // The local database keeps the e2e tenants, and their invitations, from run to run. Only while
      // Mailpit catches the emails: real ones keep the product's own limit (docs/adr/0048).
      ...(localEmailProvider(dotenv).name === 'mailpit' ? { INVITATIONS_PER_DAY: '10000' } : {}),
      SERVICE_CLIENT_SECRET: dotenv['TENANCY_CLIENT_SECRET'] ?? '',
      DIRECTORY_CLIENT_SECRET: dotenv['DIRECTORY_CLIENT_SECRET'] ?? '',
    }),
  },
  // Counts members from the tenancy service's events, so it starts before the e2e tenants are made.
  { name: 'entitlement', dir: 'services/entitlement', port: 'ENTITLEMENT_PORT' },
  // Records every service's events, so it too starts before the e2e tenants are made.
  { name: 'audit', dir: 'services/audit', port: 'AUDIT_PORT' },
  // Hears of plan changes and members who leave from events, so it too starts first. Its emails go
  // to Mailpit, which catches them all (infra/compose.yaml), or to Resend (docs/adr/0048). As its
  // own client it has Keycloak send the password reset emails (docs/adr/0050)
  // and reads changes of two-factor authentication (docs/adr/0053).
  {
    name: 'notification',
    dir: 'services/notification',
    port: 'NOTIFICATION_PORT',
    requires: ['NOTIFICATION_CLIENT_SECRET', 'NOTIFIER_CLIENT_SECRET', 'UNSUBSCRIBE_SECRET'],
    env: ({ ports }, dotenv) => ({
      ...notificationEmailEnv(localEmailProvider(dotenv), ports),
      EMAIL_DISPATCH_INTERVAL_MS: '500',
      ACCOUNT_CHANGES_INTERVAL_MS: '1000',
      SERVICE_CLIENT_SECRET: dotenv['NOTIFICATION_CLIENT_SECRET'] ?? '',
      // Asks the access service who may still read the notifications (docs/adr/0069).
      NOTIFIER_CLIENT_SECRET: dotenv['NOTIFIER_CLIENT_SECRET'] ?? '',
      UNSUBSCRIBE_SECRET: dotenv['UNSUBSCRIBE_SECRET'] ?? '',
      WEB_APP_ORIGIN: `http://localhost:${String(ports.WEB_PORT)}`,
    }),
  },
  // With the fake payment provider, whose hosted pages it serves itself: no keys, no money, and
  // never in production (docs/adr/0037). Entitlement hears of its subscriptions from its events.
  {
    name: 'billing',
    dir: 'services/billing',
    port: 'BILLING_PORT',
    env: ({ ports }) => ({
      // The fake provider runs only where NODE_ENV says development or test.
      NODE_ENV: 'development',
      BILLING_PROVIDER: 'fake',
      BILLING_PUBLIC_URL: `http://127.0.0.1:${String(ports.BILLING_PORT)}`,
      WEB_APP_ORIGIN: `http://localhost:${String(ports.WEB_PORT)}`,
    }),
  },
  // >>> sample: `pnpm project:remove-sample` deletes this block
  // Made from the template, it consumes the access service's events (its decision cache), so a
  // request's trace reaches a consumer locally too.
  { name: 'sample', dir: 'examples/sample', port: 'SAMPLE_PORT' },
  // <<< sample
];

/** The command line after `node`: the preload instruments the service before it loads. */
export const SERVICE_ARGS: readonly string[] = [
  '--import',
  '@workspace/telemetry/register',
  'src/main.ts',
];

function required(dotenv: Readonly<Record<string, string>>, keys: readonly string[]): void {
  const missing = keys.filter((key) => (dotenv[key] ?? '') === '');
  if (missing.length > 0) {
    throw new Error(`.env lacks ${missing.join(', ')}. Run \`pnpm env:init\` first.`);
  }
}

/**
 * OpenTelemetry settings for a local process: traces, metrics and logs go over OTLP/HTTP to the
 * collector of the local infrastructure, which forwards them to Tempo, Prometheus and Loki
 * (docs/adr/0017). The web app gets the same, under its own service name. The project's name is
 * the `service.namespace` of all of them, so two products sending to one backend (Grafana Cloud,
 * docs/adr/0028) stay apart; Prometheus's `job` label becomes `<name>/<service>` (docs/adr/0032).
 */
export function localTelemetryEnv(
  serviceName: string,
  context: Pick<ComposeContext, 'config' | 'ports'>,
): Readonly<Record<string, string>> {
  return {
    OTEL_SERVICE_NAME: serviceName,
    OTEL_RESOURCE_ATTRIBUTES: `service.namespace=${context.config.name}`,
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(context.ports.OTEL_HTTP_PORT)}`,
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
    // As often as Prometheus scrapes (infra/prometheus), not the SDK's default of a minute.
    OTEL_METRIC_EXPORT_INTERVAL: '15000',
  };
}

/**
 * The URL of one of a service's database roles on the local infrastructure, with its password from
 * .env (infra/postgres/init). A secret: never log it.
 */
export function servicePostgresUrl(
  service: string,
  role: 'app' | 'migrator',
  context: Pick<ComposeContext, 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): string {
  const password = dotenv[`${service.toUpperCase()}_${role.toUpperCase()}_PASSWORD`] ?? '';
  // 127.0.0.1, not localhost: the containers bind to IPv4, and localhost may resolve to ::1.
  return `postgresql://${service}_${role}:${encodeURIComponent(password)}@127.0.0.1:${String(context.ports.POSTGRES_PORT)}/${service}`;
}

function postgresUrl(
  service: LocalService,
  role: 'app' | 'migrator',
  context: Pick<ComposeContext, 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): string {
  return servicePostgresUrl(service.name, role, context, dotenv);
}

/**
 * The environment of a service's migration step: the migrator role, which owns the schema. Only the
 * migration step gets it; the running service has no use for it (least privilege).
 */
export function localMigrationEnv(
  service: LocalService,
  context: Pick<ComposeContext, 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  required(dotenv, [`${service.name.toUpperCase()}_MIGRATOR_PASSWORD`]);
  return {
    LOG_LEVEL: 'info',
    MIGRATION_DATABASE_URL: postgresUrl(service, 'migrator', context, dotenv),
  };
}

/** The environment of the running service. */
export function localServiceEnv(
  service: LocalService,
  context: Pick<ComposeContext, 'config' | 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const upper = service.name.toUpperCase();
  required(dotenv, [
    `${upper}_APP_PASSWORD`,
    `RABBITMQ_${upper}_PASSWORD`,
    ...(service.requires ?? []),
  ]);
  const { RABBITMQ_AMQP_PORT, KEYCLOAK_PORT, ACCESS_PORT } = context.ports;
  return {
    PORT: String(context.ports[service.port]),
    HOST: '127.0.0.1',
    // Request lines are info: they are what Loki is queried for (by tenantId).
    LOG_LEVEL: 'info',
    DATABASE_URL: postgresUrl(service, 'app', context, dotenv),
    RABBITMQ_URL: `amqp://${service.name}:${encodeURIComponent(dotenv[`RABBITMQ_${upper}_PASSWORD`] ?? '')}@127.0.0.1:${String(RABBITMQ_AMQP_PORT)}`,
    // KC_HOSTNAME in infra/compose.yaml makes this the issuer of every token.
    OIDC_ISSUER: `http://localhost:${String(KEYCLOAK_PORT)}/realms/${context.config.name}`,
    // Services made from the template ask the access service for decisions (docs/adr/0013).
    ACCESS_URL: `http://127.0.0.1:${String(ACCESS_PORT)}`,
    ...localTelemetryEnv(service.name, context),
    ...service.env?.(context, dotenv),
  };
}

/** The URLs the web app calls the services at. */
export function localServiceUrls(
  context: Pick<ComposeContext, 'ports'>,
): Readonly<
  Record<
    | 'TENANCY_URL'
    | 'ACCESS_URL'
    | 'ENTITLEMENT_URL'
    | 'AUDIT_URL'
    | 'NOTIFICATION_URL'
    | 'BILLING_URL',
    string
  >
> {
  return {
    BILLING_URL: `http://127.0.0.1:${String(context.ports.BILLING_PORT)}`,
    TENANCY_URL: `http://127.0.0.1:${String(context.ports.TENANCY_PORT)}`,
    ACCESS_URL: `http://127.0.0.1:${String(context.ports.ACCESS_PORT)}`,
    ENTITLEMENT_URL: `http://127.0.0.1:${String(context.ports.ENTITLEMENT_PORT)}`,
    AUDIT_URL: `http://127.0.0.1:${String(context.ports.AUDIT_PORT)}`,
    NOTIFICATION_URL: `http://127.0.0.1:${String(context.ports.NOTIFICATION_PORT)}`,
  };
}

async function waitUntilReady(url: string, child: ChildProcess, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`exited with code ${String(child.exitCode)}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`not ready after ${String(timeoutMs / 1000)} s`);
}

export interface RunningServices {
  /** The names of the services started. */
  readonly names: readonly string[];
  stop(): void;
}

/** Migrates and starts every local service; throws (after stopping them) when one fails. */
export async function startLocalServices(
  context: Pick<ComposeContext, 'root' | 'config' | 'ports'>,
  dotenv: Readonly<Record<string, string>>,
  /** Set for every service as well, e.g. error reporting (docs/adr/0027). */
  sharedEnv: Readonly<Record<string, string>> = {},
): Promise<RunningServices> {
  const children: ChildProcess[] = [];
  const started = LOCAL_SERVICES;
  const stop = (): void => {
    for (const child of children) if (child.exitCode === null) child.kill();
  };
  try {
    for (const service of started) {
      const cwd = path.join(context.root, service.dir);
      const migrate = spawnSync(process.execPath, ['src/migrate.ts'], {
        cwd,
        env: { ...process.env, ...localMigrationEnv(service, context, dotenv) },
        stdio: 'inherit',
      });
      if (migrate.status !== 0) throw new Error(`${service.name}: migration failed`);
      // As in the service's `start` script and image.
      const child = spawn(process.execPath, SERVICE_ARGS, {
        cwd,
        env: { ...process.env, ...localServiceEnv(service, context, dotenv), ...sharedEnv },
        stdio: 'inherit',
      });
      children.push(child);
      const url = `http://127.0.0.1:${String(context.ports[service.port])}/health/ready`;
      await waitUntilReady(url, child, 60_000).catch((error: unknown) => {
        throw new Error(`${service.name}: ${error instanceof Error ? error.message : 'failed'}`);
      });
      console.log(
        `${service.name} service: http://127.0.0.1:${String(context.ports[service.port])}`,
      );
    }
  } catch (error) {
    stop();
    throw error;
  }
  return { names: started.map((service) => service.name), stop };
}
