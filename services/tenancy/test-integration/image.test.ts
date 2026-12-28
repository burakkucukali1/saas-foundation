import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import {
  startTestPostgres,
  startTestRabbitMq,
  type TestPostgres,
  type TestRabbitMq,
} from '@workspace/testing';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVICE_NAME } from '../src/config.ts';

// Smoke test of the production image: build it, run the migration step and the service against a
// real database, and check what the image contains. Built with the Docker CLI (BuildKit), which
// applies .dockerignore before reading the context.

const REPO_ROOT = path.join(import.meta.dirname, '..', '..', '..');
const DOCKERFILE = path.join(import.meta.dirname, '..', 'Dockerfile');
const IMAGE = `tenancy-service:it-${randomBytes(4).toString('hex')}`;
const PORT = 3000;
const NO_TELEMETRY_EXPORT = {
  OTEL_TRACES_EXPORTER: 'none',
  OTEL_METRICS_EXPORTER: 'none',
  OTEL_LOGS_EXPORTER: 'none',
};

let network: StartedNetwork | undefined;
let postgres: TestPostgres | undefined;
let rabbitmq: TestRabbitMq | undefined;
let service: StartedTestContainer | undefined;
let migration: { status: number | null; output: string } | undefined;
let base = '';
const serviceLogs: string[] = [];

function tryDocker(args: readonly string[]): { status: number | null; output: string } {
  const result = spawnSync('docker', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

function docker(args: readonly string[]): string {
  const { status, output } = tryDocker(args);
  if (status !== 0) throw new Error(`docker ${args[0] ?? ''} failed:\n${output}`);
  return output.trim();
}

/** Runs the image's migration step once, as `role`, and returns its exit status and output. */
function migrateAs(role: string): { status: number | null; output: string } {
  if (network === undefined) throw new Error('no network');
  return tryDocker([
    'run',
    '--rm',
    '--network',
    network.getName(),
    '--env',
    `MIGRATION_DATABASE_URL=${database().networkConnectionString(role, SERVICE_NAME)}`,
    ...Object.entries(NO_TELEMETRY_EXPORT).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    IMAGE,
    'node',
    'src/migrate.ts',
  ]);
}

function database(): TestPostgres {
  if (postgres === undefined) throw new Error('PostgreSQL did not start');
  return postgres;
}

beforeAll(async () => {
  docker(['build', '--file', DOCKERFILE, '--tag', IMAGE, '.']);
  network = await new Network().start();
  [postgres, rabbitmq] = await Promise.all([
    startTestPostgres({ extraServices: [SERVICE_NAME], network }),
    startTestRabbitMq({ extraServices: [SERVICE_NAME], network }),
  ]);

  migration = migrateAs(`${SERVICE_NAME}_migrator`);
  if (migration.status !== 0) throw new Error(`migration failed:\n${migration.output}`);

  service = await new GenericContainer(IMAGE)
    .withNetwork(network)
    .withEnvironment({
      DATABASE_URL: database().networkConnectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
      // The membership events' relay and the decision cache's listener use the broker.
      RABBITMQ_URL: rabbitmq.networkUrl(SERVICE_NAME),
      // Fictional; no token reaches the verifier in this test, so its keys are never fetched, and
      // neither service is ever asked.
      OIDC_ISSUER: 'https://login.example.test/realms/fictional',
      ACCESS_URL: 'http://access.example.test:3000',
      ENTITLEMENT_URL: 'http://entitlement.example.test:3000',
      NOTIFICATION_URL: 'http://notification.example.test:3000',
      INVITATION_URL: 'https://app.example.test/invitations/accept',
      // Fictional; no member is removed or invited here, so no token of its own is ever asked for.
      SERVICE_CLIENT_SECRET: 'fictional-tenancy-client-secret',
      ...NO_TELEMETRY_EXPORT,
    })
    .withExposedPorts(PORT)
    .withLogConsumer((stream) => {
      stream.on('data', (line: Buffer | string) => serviceLogs.push(line.toString()));
    })
    .withWaitStrategy(Wait.forHttp('/health/ready', PORT).forStatusCode(200))
    .start();
  base = `http://${service.getHost()}:${String(service.getMappedPort(PORT))}`;
});

afterAll(async () => {
  await service?.stop();
  await postgres?.stop();
  await rabbitmq?.stop();
  await network?.stop();
  spawnSync('docker', ['image', 'rm', '--force', IMAGE]);
});

async function exec(command: string): Promise<string> {
  if (service === undefined) throw new Error('service did not start');
  const result = await service.exec(['sh', '-c', command]);
  return result.output.trim();
}

describe('the service image', () => {
  it('runs the migration step as the migrator and refuses the app role', () => {
    expect(migration?.status).toBe(0);
    const asApp = migrateAs(`${SERVICE_NAME}_app`);
    expect(asApp.status).not.toBe(0);
    expect(asApp.output).toContain(`Migrations must run as ${SERVICE_NAME}_migrator`);
  });

  it('migrates, starts ready under row-level security, and requires an access token', async () => {
    const ready = await fetch(`${base}/health/ready`);
    expect(await ready.json()).toMatchObject({ checks: { database: 'ok', rowSecurity: 'ok' } });
    const anonymous = await fetch(`${base}/me/tenants`);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('www-authenticate')).toBe('Bearer');
  });

  it('runs as the unprivileged node user and cannot change its code', async () => {
    expect(await exec('id -u')).toBe('1000');
    expect(await exec('touch src/main.ts 2>/dev/null && echo writable || echo read-only')).toBe(
      'read-only',
    );
  });

  it('keeps workspace packages outside node_modules, so Node can strip their types', async () => {
    expect(await exec('readlink -f node_modules/@workspace/http')).toBe('/app/packages/http');
  });

  it('contains no tests, environment files, git history or development-only workspace packages', async () => {
    const found = await exec(
      "find /app -path /app/node_modules -prune -o -path '*/node_modules' -prune -o " +
        "\\( -name '*.test.ts' -o -name 'test-integration' -o -name '.env*' -o -name '.git' " +
        "-o -path '/app/tooling' -o -path '/app/packages/testing' \\) -print",
    );
    expect(found).toBe('');
  });

  it('contains no package managers, which the service never uses', async () => {
    expect(await exec('command -v npm npx corepack yarn pnpm || true')).toBe('');
  });

  it('logs JSON with the service name and no connection string', () => {
    const logs = serviceLogs.join('');
    expect(logs).toContain('"service":"tenancy"');
    expect(logs).toContain('server listening');
    expect(logs).not.toContain('postgres://');
  });

  it('shuts down gracefully on SIGTERM', async () => {
    if (service === undefined) throw new Error('service did not start');
    const stopped = service;
    service = undefined;
    // Kept after stopping, to read its exit code; removed below.
    await stopped.stop({ timeout: 15_000, remove: false });
    try {
      expect(docker(['inspect', '--format', '{{.State.ExitCode}}', stopped.getId()])).toBe('0');
      expect(serviceLogs.join('')).toContain('shutdown complete');
    } finally {
      tryDocker(['rm', '--force', stopped.getId()]);
    }
  });
});
