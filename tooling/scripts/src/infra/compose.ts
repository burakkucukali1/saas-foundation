// Runs `docker compose` for the local infrastructure with names and ports from project.config.json.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import path from 'node:path';
import { readConfig, type ProjectConfig } from '../project/names.ts';
import { repoRoot } from '../project/repo-root.ts';
import { infraPorts, type InfraPorts } from './ports.ts';

export const COMPOSE_FILE = path.join('infra', 'compose.yaml');
export const ENV_FILE = '.env';
export const ENV_EXAMPLE_FILE = '.env.example';
/** Idempotent database provisioning script, as mounted inside the postgres container. */
export const PROVISION_SCRIPT = '/docker-entrypoint-initdb.d/10-service-databases.sh';
/** Idempotent broker provisioning (infra/rabbitmq), mounted read-only into the rabbitmq container. */
export const RABBITMQ_PROVISION_SCRIPT = '/opt/provision/provision.sh';

export interface ComposeContext {
  readonly root: string;
  readonly config: ProjectConfig;
  readonly ports: InfraPorts;
}

export function composeContext(root: string = repoRoot): ComposeContext {
  const config = readConfig(root);
  return { root, config, ports: infraPorts(config.portBase) };
}

/** Environment for docker compose: shell values win over .env, so ports and name always follow the config. */
export function composeEnv(context: ComposeContext): NodeJS.ProcessEnv {
  const ports = Object.fromEntries(
    Object.entries(context.ports).map(([key, value]) => [key, String(value)]),
  );
  return { ...process.env, ...ports, COMPOSE_PROJECT_NAME: context.config.name };
}

export function composeArgs(context: ComposeContext, args: readonly string[]): string[] {
  return [
    'compose',
    '--file',
    COMPOSE_FILE,
    '--env-file',
    ENV_FILE,
    '--project-name',
    context.config.name,
    ...args,
  ];
}

/**
 * Refuses a remote Docker daemon: the local secrets would be sent to it, and "127.0.0.1" would mean
 * that remote host.
 */
export function assertLocalDockerHost(dockerHost: string | undefined): void {
  if (dockerHost === undefined || dockerHost === '') return;
  if (dockerHost.startsWith('unix://') || dockerHost.startsWith('npipe://')) return;
  throw new Error(
    `DOCKER_HOST=${dockerHost} is not a local socket. The local infrastructure only runs on a local Docker daemon; unset DOCKER_HOST.`,
  );
}

export function compose(
  context: ComposeContext,
  args: readonly string[],
  options: {
    readonly capture?: boolean;
    readonly input?: string;
    /** Extra variables for the docker client, e.g. a value that `exec -e NAME` forwards without exposing it in arguments. */
    readonly env?: Readonly<Record<string, string>>;
  } = {},
): SpawnSyncReturns<string> {
  assertLocalDockerHost(process.env['DOCKER_HOST']);
  const result = spawnSync('docker', composeArgs(context, args), {
    cwd: context.root,
    env: { ...composeEnv(context), ...options.env },
    encoding: 'utf8',
    // `input` needs a pipe for stdin even when the output goes to the terminal.
    stdio:
      options.capture === true
        ? 'pipe'
        : [options.input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
    ...(options.input === undefined ? {} : { input: options.input }),
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error !== undefined) throw new Error(`Could not run docker: ${result.error.message}`);
  return result;
}

export interface ServiceState {
  readonly service: string;
  readonly state: string;
  readonly health: string;
  readonly publishers: readonly { readonly url: string; readonly publishedPort: number }[];
}

/** Parses `docker compose ps --format json` (one object per line, or a JSON array). */
export function parseComposePs(output: string): ServiceState[] {
  const trimmed = output.trim();
  if (trimmed === '') return [];
  const raw: unknown[] = trimmed.startsWith('[')
    ? (JSON.parse(trimmed) as unknown[])
    : trimmed.split(/\r?\n/).map((line) => JSON.parse(line) as unknown);
  return raw.map((item) => {
    const entry = item as {
      Service?: string;
      State?: string;
      Health?: string;
      Publishers?: { URL?: string; PublishedPort?: number }[] | null;
    };
    return {
      service: entry.Service ?? '?',
      state: entry.State ?? '?',
      health: entry.Health ?? '',
      publishers: (entry.Publishers ?? [])
        .filter((publisher) => (publisher.PublishedPort ?? 0) > 0)
        .map((publisher) => ({
          url: publisher.URL ?? '',
          publishedPort: publisher.PublishedPort ?? 0,
        })),
    };
  });
}

/** A service is ready when running and, if it defines a healthcheck, healthy. */
export function isReady(state: ServiceState): boolean {
  return state.state === 'running' && (state.health === '' || state.health === 'healthy');
}
