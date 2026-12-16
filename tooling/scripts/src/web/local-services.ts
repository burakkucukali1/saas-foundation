// The services the web app calls (tenancy and access), run as local processes against the local
// infrastructure for `pnpm web:dev|web:start|web:e2e` (docs/adr/0016). Each is migrated, started, and
// waited for until /health/ready answers. Passwords come from .env and go to the child processes
// only, never to the output. Node built-ins only.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { ComposeContext } from '../infra/compose.ts';
import type { PortName } from '../infra/ports.ts';

export interface LocalService {
  readonly name: 'tenancy' | 'access';
  readonly port: PortName;
}

export const LOCAL_SERVICES: readonly LocalService[] = [
  { name: 'tenancy', port: 'TENANCY_PORT' },
  { name: 'access', port: 'ACCESS_PORT' },
];

function required(dotenv: Readonly<Record<string, string>>, keys: readonly string[]): void {
  const missing = keys.filter((key) => (dotenv[key] ?? '') === '');
  if (missing.length > 0) {
    throw new Error(`.env lacks ${missing.join(', ')}. Run \`pnpm env:init\` first.`);
  }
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
  const { POSTGRES_PORT, RABBITMQ_AMQP_PORT, KEYCLOAK_PORT } = context.ports;
  // 127.0.0.1, not localhost: the containers bind to IPv4, and localhost may resolve to ::1.
  const postgres = (role: 'app' | 'migrator'): string =>
    `postgresql://${service.name}_${role}:${encodeURIComponent(dotenv[`${upper}_${role.toUpperCase()}_PASSWORD`] ?? '')}@127.0.0.1:${String(POSTGRES_PORT)}/${service.name}`;
  return {
    PORT: String(context.ports[service.port]),
    HOST: '127.0.0.1',
    LOG_LEVEL: 'warn',
    DATABASE_URL: postgres('app'),
    MIGRATION_DATABASE_URL: postgres('migrator'),
    RABBITMQ_URL: `amqp://${service.name}:${encodeURIComponent(dotenv[`RABBITMQ_${upper}_PASSWORD`] ?? '')}@127.0.0.1:${String(RABBITMQ_AMQP_PORT)}`,
    // KC_HOSTNAME in infra/compose.yaml makes this the issuer of every token.
    OIDC_ISSUER: `http://localhost:${String(KEYCLOAK_PORT)}/realms/${context.config.name}`,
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
  stop(): void;
}

/** Migrates and starts every local service; throws (after stopping them) when one fails. */
export async function startLocalServices(
  context: Pick<ComposeContext, 'root' | 'config' | 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): Promise<RunningServices> {
  const children: ChildProcess[] = [];
  const stop = (): void => {
    for (const child of children) if (child.exitCode === null) child.kill();
  };
  try {
    for (const service of LOCAL_SERVICES) {
      const cwd = path.join(context.root, 'services', service.name);
      const env = { ...process.env, ...localServiceEnv(service, context, dotenv) };
      const migrate = spawnSync(process.execPath, ['src/migrate.ts'], {
        cwd,
        env,
        stdio: 'inherit',
      });
      if (migrate.status !== 0) throw new Error(`${service.name}: migration failed`);
      const child = spawn(process.execPath, ['src/main.ts'], { cwd, env, stdio: 'inherit' });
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
  return { stop };
}
