// Runs `docker compose` for the local infrastructure with names and ports from project.config.json.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { readConfig, type ProjectConfig } from '../project/names.ts';
import { repoRoot } from '../project/repo-root.ts';
import { readEnvFile } from './env-file.ts';
import { infraPorts, type InfraPorts } from './ports.ts';

export const COMPOSE_FILE = path.join('infra', 'compose.yaml');
/** Added after COMPOSE_FILE when the Grafana Cloud export is on (docs/adr/0028). */
export const GRAFANA_CLOUD_COMPOSE_FILE = path.join('infra', 'compose.grafana-cloud.yaml');
/** All three turn the export on; none turns it off. */
export const GRAFANA_CLOUD_KEYS = [
  'GRAFANA_CLOUD_OTLP_ENDPOINT',
  'GRAFANA_CLOUD_INSTANCE_ID',
  'GRAFANA_CLOUD_API_TOKEN',
] as const;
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
  /** The collector also exports to Grafana Cloud (docs/adr/0028). */
  readonly grafanaCloud?: boolean;
  /** Why the export is off although some of its keys are set; `infra:up` stops on it. */
  readonly grafanaCloudProblem?: string;
}

export type GrafanaCloudExport =
  { readonly on: true } | { readonly on: false; readonly problem?: string };

/**
 * Whether the collector exports to Grafana Cloud: only when all three keys have a value. Some but not
 * all, an endpoint that is not an https URL, or CI (which sends test traffic and holds no such secret,
 * docs/adr/0018) leave it off with a problem that `infra:up` stops on. Problems name keys, never
 * values. Commands that do not start the collector (down, reset, logs) just run without it.
 */
export function grafanaCloudExport(
  values: Readonly<Record<string, string | undefined>>,
): GrafanaCloudExport {
  const set = GRAFANA_CLOUD_KEYS.filter((key) => (values[key] ?? '').trim() !== '');
  if (set.length === 0) return { on: false };
  // Compose passes values as they are: a padded one would reach the collector broken.
  const padded = set.filter((key) => values[key] !== values[key]?.trim());
  if (padded.length > 0) {
    return {
      on: false,
      problem: `${padded.join(', ')} has spaces around its value; remove them.`,
    };
  }
  if (set.length < GRAFANA_CLOUD_KEYS.length) {
    const missing = GRAFANA_CLOUD_KEYS.filter((key) => !set.includes(key));
    return {
      on: false,
      problem: `The Grafana Cloud export needs all of ${GRAFANA_CLOUD_KEYS.join(', ')}; ${missing.join(', ')} is empty. Set it, or empty all three to turn the export off.`,
    };
  }
  if (values['CI'] === 'true') {
    return {
      on: false,
      problem:
        'The Grafana Cloud export is for local use only and stays off in CI (docs/adr/0028).',
    };
  }
  const endpoint = URL.parse(values['GRAFANA_CLOUD_OTLP_ENDPOINT'] ?? '');
  if (endpoint?.protocol !== 'https:' || endpoint.username !== '' || endpoint.password !== '') {
    return {
      on: false,
      problem:
        'GRAFANA_CLOUD_OTLP_ENDPOINT must be an https URL without credentials, e.g. https://otlp-gateway-<region>.grafana.net/otlp.',
    };
  }
  return { on: true };
}

/** Stops `infra:up` before Compose runs when the export is half set (docs/adr/0028). */
export function assertGrafanaCloudStartable(
  context: Pick<ComposeContext, 'grafanaCloudProblem'>,
): void {
  if (context.grafanaCloudProblem !== undefined) throw new Error(context.grafanaCloudProblem);
}

export function composeContext(root: string = repoRoot): ComposeContext {
  const config = readConfig(root);
  const envFile = path.join(root, ENV_FILE);
  // As in Compose itself, a value in the shell wins over the env file.
  const values = { ...(existsSync(envFile) ? readEnvFile(envFile) : {}), ...process.env };
  const cloud = grafanaCloudExport(values);
  return {
    root,
    config,
    ports: infraPorts(config.portBase),
    grafanaCloud: cloud.on,
    ...(!cloud.on && cloud.problem !== undefined ? { grafanaCloudProblem: cloud.problem } : {}),
  };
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
    ...(context.grafanaCloud === true ? ['--file', GRAFANA_CLOUD_COMPOSE_FILE] : []),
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
