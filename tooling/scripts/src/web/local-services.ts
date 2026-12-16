// The services the web app calls (tenancy and access), and the sample service as a consumer of their
// events, run as local processes against the local infrastructure for `pnpm web:dev|web:start|web:e2e`
// (docs/adr/0016, 0017). Each is migrated, started, and waited for until /health/ready answers.
// Passwords come from .env and go to the child processes only, never to the output. Node built-ins
// only.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ComposeContext } from '../infra/compose.ts';
import type { PortName } from '../infra/ports.ts';

export interface LocalService {
  readonly name: string;
  /** Its folder, relative to the repository root. */
  readonly dir: string;
  readonly port: PortName;
  /** Started only while its folder exists: `pnpm project:remove-sample` deletes the sample. */
  readonly optional?: boolean;
}

export const LOCAL_SERVICES: readonly LocalService[] = [
  { name: 'tenancy', dir: 'services/tenancy', port: 'TENANCY_PORT' },
  { name: 'access', dir: 'services/access', port: 'ACCESS_PORT' },
  // A service made from the template: it consumes the access service's events (its decision cache),
  // so a request's trace reaches a consumer locally too.
  { name: 'sample', dir: 'examples/sample', port: 'SAMPLE_PORT', optional: true },
];

/** The local services that exist in this copy of the repository. */
export function localServicesIn(root: string): LocalService[] {
  return LOCAL_SERVICES.filter(
    (service) => service.optional !== true || existsSync(path.join(root, service.dir)),
  );
}

function required(dotenv: Readonly<Record<string, string>>, keys: readonly string[]): void {
  const missing = keys.filter((key) => (dotenv[key] ?? '') === '');
  if (missing.length > 0) {
    throw new Error(`.env lacks ${missing.join(', ')}. Run \`pnpm env:init\` first.`);
  }
}

/**
 * OpenTelemetry settings for a local process: traces, metrics and logs go over OTLP/HTTP to the
 * collector of the local infrastructure, which forwards them to Tempo, Prometheus and Loki
 * (docs/adr/0017). The web app gets the same, under its own service name.
 */
export function localTelemetryEnv(
  serviceName: string,
  context: Pick<ComposeContext, 'ports'>,
): Readonly<Record<string, string>> {
  return {
    OTEL_SERVICE_NAME: serviceName,
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(context.ports.OTEL_HTTP_PORT)}`,
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
  };
}

/** The environment of one service, for its migration and for the service itself. */
export function localServiceEnv(
  service: LocalService,
  context: Pick<ComposeContext, 'config' | 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const upper = service.name.toUpperCase();
  required(dotenv, [
    `${upper}_APP_PASSWORD`,
    `${upper}_MIGRATOR_PASSWORD`,
    `RABBITMQ_${upper}_PASSWORD`,
  ]);
  const { POSTGRES_PORT, RABBITMQ_AMQP_PORT, KEYCLOAK_PORT, ACCESS_PORT } = context.ports;
  // 127.0.0.1, not localhost: the containers bind to IPv4, and localhost may resolve to ::1.
  const postgres = (role: 'app' | 'migrator'): string =>
    `postgresql://${service.name}_${role}:${encodeURIComponent(dotenv[`${upper}_${role.toUpperCase()}_PASSWORD`] ?? '')}@127.0.0.1:${String(POSTGRES_PORT)}/${service.name}`;
  return {
    PORT: String(context.ports[service.port]),
    HOST: '127.0.0.1',
    // Request lines are info: they are what Loki is queried for (by tenantId).
    LOG_LEVEL: 'info',
    DATABASE_URL: postgres('app'),
    MIGRATION_DATABASE_URL: postgres('migrator'),
    RABBITMQ_URL: `amqp://${service.name}:${encodeURIComponent(dotenv[`RABBITMQ_${upper}_PASSWORD`] ?? '')}@127.0.0.1:${String(RABBITMQ_AMQP_PORT)}`,
    // KC_HOSTNAME in infra/compose.yaml makes this the issuer of every token.
    OIDC_ISSUER: `http://localhost:${String(KEYCLOAK_PORT)}/realms/${context.config.name}`,
    // Services made from the template ask the access service for decisions (docs/adr/0013).
    ACCESS_URL: `http://127.0.0.1:${String(ACCESS_PORT)}`,
    ...localTelemetryEnv(service.name, context),
  };
}

/** The URLs the web app calls the services at. */
export function localServiceUrls(
  context: Pick<ComposeContext, 'ports'>,
): Readonly<Record<'TENANCY_URL' | 'ACCESS_URL', string>> {
  return {
    TENANCY_URL: `http://127.0.0.1:${String(context.ports.TENANCY_PORT)}`,
    ACCESS_URL: `http://127.0.0.1:${String(context.ports.ACCESS_PORT)}`,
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
): Promise<RunningServices> {
  const children: ChildProcess[] = [];
  const started = localServicesIn(context.root);
  const stop = (): void => {
    for (const child of children) if (child.exitCode === null) child.kill();
  };
  try {
    for (const service of started) {
      const cwd = path.join(context.root, service.dir);
      const env = { ...process.env, ...localServiceEnv(service, context, dotenv) };
      const migrate = spawnSync(process.execPath, ['src/migrate.ts'], {
        cwd,
        env,
        stdio: 'inherit',
      });
      if (migrate.status !== 0) throw new Error(`${service.name}: migration failed`);
      // As in the service's `start` script and image: the preload instruments it before it loads.
      const child = spawn(
        process.execPath,
        ['--import', '@workspace/telemetry/register', 'src/main.ts'],
        { cwd, env, stdio: 'inherit' },
      );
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
