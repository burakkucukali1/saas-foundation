import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import {
  startTestPostgres,
  startTestRabbitMq,
  type TestPostgres,
  type TestRabbitMq,
} from '@workspace/testing';
import { connect, type Channel, type ChannelModel } from 'amqplib';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, withTenantTransaction } from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { connectBroker, EVENTS_EXCHANGE } from '@workspace/messaging';
import { SERVICE_NAME } from '../src/config.ts';

// Smoke test of the production image: build it, run the migration step and the service against a
// real database, and check what the image contains. Built with the Docker CLI (BuildKit), which
// applies .dockerignore before reading the context.

const REPO_ROOT = path.join(import.meta.dirname, '..', '..', '..');
const DOCKERFILE = path.join(import.meta.dirname, '..', 'Dockerfile');
const IMAGE = `entitlement-service:it-${randomBytes(4).toString('hex')}`;
const PORT = 3000;
const NO_TELEMETRY_EXPORT = {
  OTEL_TRACES_EXPORTER: 'none',
  OTEL_METRICS_EXPORTER: 'none',
  OTEL_LOGS_EXPORTER: 'none',
};

let network: StartedNetwork | undefined;
let postgres: TestPostgres | undefined;
let rabbitmq: TestRabbitMq | undefined;
let broker: ChannelModel | undefined;
let probe: { channel: Channel; queue: string } | undefined;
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

/** Runs the image's operator CLI once, as the app role, and returns its exit status and output. */
function cli(args: readonly string[]): { status: number | null; output: string } {
  if (network === undefined) throw new Error('no network');
  return tryDocker([
    'run',
    '--rm',
    '--network',
    network.getName(),
    '--env',
    `DATABASE_URL=${database().networkConnectionString(`${SERVICE_NAME}_app`, SERVICE_NAME)}`,
    ...Object.entries(NO_TELEMETRY_EXPORT).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    IMAGE,
    'node',
    'src/cli.ts',
    ...args,
  ]);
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
  // The administrator listens to every event of this service, as a consumer would.
  broker = await connect(rabbitmq.url('admin'));
  const channel = await broker.createChannel();
  const { queue } = await channel.assertQueue('', { exclusive: true });
  await channel.bindQueue(queue, 'events', `${SERVICE_NAME}.#`);
  probe = { channel, queue };

  migration = migrateAs(`${SERVICE_NAME}_migrator`);
  if (migration.status !== 0) throw new Error(`migration failed:\n${migration.output}`);

  service = await new GenericContainer(IMAGE)
    .withNetwork(network)
    .withEnvironment({
      DATABASE_URL: database().networkConnectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
      RABBITMQ_URL: rabbitmq.networkUrl(SERVICE_NAME),
      // Fictional; no valid token reaches the service in this test, so neither is ever asked.
      OIDC_ISSUER: 'https://login.example.test/realms/fictional',
      ACCESS_URL: 'http://access.example.test:3000',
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
  await broker?.close();
  await rabbitmq?.stop();
  await postgres?.stop();
  await network?.stop();
  spawnSync('docker', ['image', 'rm', '--force', IMAGE]);
});

async function exec(command: string): Promise<string> {
  if (service === undefined) throw new Error('service did not start');
  const result = await service.exec(['sh', '-c', command]);
  return result.output.trim();
}

// A fictional tenant.
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';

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
    const recorded = await fetch(`${base}/tenants/${TENANT}/usage/api-calls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quantity: 1 }),
    });
    expect(recorded.status).toBe(401);
    expect(recorded.headers.get('www-authenticate')).toMatch(/^Bearer/);
  });

  it('assigns a plan with its operator CLI and publishes plan.changed as its own broker user', async () => {
    if (probe === undefined) throw new Error('no probe queue');
    // The CLI writes the plan and its event; the relay of the running service publishes it.
    const assigned = cli(['plan', 'assign', '--tenant', TENANT, '--plan', 'standard']);
    expect(assigned.status).toBe(0);
    expect(assigned.output).toContain('{"plan":"standard","previousPlan":"free","changed":true}');
    const deadline = Date.now() + 20_000;
    for (;;) {
      const message = await probe.channel.get(probe.queue, { noAck: true });
      if (message !== false) {
        expect(message.properties.userId).toBe(SERVICE_NAME);
        const event = JSON.parse(message.content.toString('utf8')) as Record<string, unknown>;
        expect(event).toMatchObject({
          type: 'entitlement.plan.changed.v1',
          tenantId: TENANT,
          payload: {
            plan: 'standard',
            previousPlan: 'free',
            actor: { kind: 'operator', operator: 'entitlement-cli' },
          },
        });
        break;
      }
      if (Date.now() > deadline) throw new Error('the plan.changed event was not published');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });

  it('refuses a plan the catalog does not have, with exit code 2', () => {
    const refused = cli(['plan', 'assign', '--tenant', TENANT, '--plan', 'platinum']);
    expect(refused.status).toBe(2);
    expect(refused.output).toContain('There is no plan platinum.');
  });

  it("counts members from the tenancy service's events, as its membership consumer", async () => {
    if (rabbitmq === undefined) throw new Error('RabbitMQ did not start');
    const tenant = '0e0e0e0e-0000-4000-8000-00000000000e';
    const tenancy = await connectBroker({ url: rabbitmq.url('tenancy') });
    try {
      const id = '0f000000-0000-4000-8000-000000000001';
      const envelope = {
        id,
        type: 'tenancy.member.added.v1',
        tenantId: tenant,
        correlationId: 'provision-image',
        occurredAt: new Date().toISOString(),
        payload: { subject: 'user-image-owner', version: 1, systemRole: 'owner' },
      };
      await tenancy.publish(EVENTS_EXCHANGE, envelope.type, Buffer.from(JSON.stringify(envelope)), {
        persistent: true,
        messageId: id,
        userId: 'tenancy',
        contentType: 'application/json',
      });
    } finally {
      await tenancy.close();
    }
    const logger = createLogger({ name: 'entitlement-image-it', level: 'silent' });
    const pool = createPool({
      connectionString: database().connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
      applicationName: 'entitlement-image-it',
      logger,
    });
    try {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const { rows } = await withTenantTransaction(pool, tenant, (client) =>
          client.query<{ members: number }>('SELECT members FROM tenant_entitlements'),
        );
        if (rows.length > 0) {
          expect(rows).toEqual([{ members: 1 }]);
          break;
        }
        if (Date.now() > deadline) throw new Error('the member was not counted');
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      await pool.end();
    }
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
    expect(logs).toContain('"service":"entitlement"');
    expect(logs).toContain('server listening');
    expect(logs).not.toContain('postgres://');
    expect(logs).not.toContain('amqp://');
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
