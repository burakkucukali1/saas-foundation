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
import { connect } from 'amqplib';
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
const IMAGE = `audit-service:it-${randomBytes(4).toString('hex')}`;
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

/** A role's creation, as version 2 of the role event says it (docs/adr/0036): audit records it. */
const CREATED_ROLE = {
  roleId: '0c0c0c0c-0000-4000-8000-00000000000c',
  change: 'created',
  after: { name: 'readers', permissions: ['access.roles.read'] },
};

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
    expect(await ready.json()).toMatchObject({
      checks: { database: 'ok', rowSecurity: 'ok', appendOnly: 'ok' },
    });
    const listed = await fetch(`${base}/tenants/${TENANT}/audit-records`);
    expect(listed.status).toBe(401);
    expect(listed.headers.get('www-authenticate')).toMatch(/^Bearer/);
  });

  it('records the events of other services, each as its own broker user published it', async () => {
    if (rabbitmq === undefined) throw new Error('RabbitMQ did not start');
    const published = [
      {
        publisher: 'tenancy',
        envelope: {
          id: '0f000000-0000-4000-8000-000000000001',
          type: 'tenancy.member.added.v1',
          tenantId: TENANT,
          correlationId: 'provision-image',
          occurredAt: '2026-12-15T09:00:00.000Z',
          payload: { subject: 'user-image-owner', version: 1, systemRole: 'owner' },
        },
      },
      {
        publisher: 'access',
        envelope: {
          id: '0f000000-0000-4000-8000-000000000002',
          type: 'access.role.changed.v2',
          tenantId: TENANT,
          correlationId: 'req-image-role',
          occurredAt: '2026-12-15T09:00:01.000Z',
          payload: CREATED_ROLE,
        },
      },
    ];
    for (const { publisher, envelope } of published) {
      const connection = await connectBroker({ url: rabbitmq.url(publisher) });
      try {
        await connection.publish(
          EVENTS_EXCHANGE,
          envelope.type,
          Buffer.from(JSON.stringify(envelope)),
          {
            persistent: true,
            messageId: envelope.id,
            userId: publisher,
            contentType: 'application/json',
          },
        );
      } finally {
        await connection.close();
      }
    }
    const logger = createLogger({ name: 'audit-image-it', level: 'silent' });
    const pool = createPool({
      connectionString: database().connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
      applicationName: 'audit-image-it',
      logger,
    });
    try {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const { rows } = await withTenantTransaction(pool, TENANT, (client) =>
          client.query<Record<string, unknown>>(
            `SELECT event_id, event_type, subject, correlation_id, payload
               FROM audit_records ORDER BY occurred_at`,
          ),
        );
        if (rows.length === published.length) {
          expect(rows).toEqual([
            {
              event_id: '0f000000-0000-4000-8000-000000000001',
              event_type: 'tenancy.member.added.v1',
              subject: 'user-image-owner',
              correlation_id: 'provision-image',
              payload: { subject: 'user-image-owner', version: 1, systemRole: 'owner' },
            },
            {
              event_id: '0f000000-0000-4000-8000-000000000002',
              event_type: 'access.role.changed.v2',
              subject: null,
              correlation_id: 'req-image-role',
              payload: CREATED_ROLE,
            },
          ]);
          break;
        }
        if (Date.now() > deadline)
          throw new Error(`only ${String(rows.length)} events were recorded`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      await pool.end();
    }
  });

  it('dead-letters an event outside its contract and records none of it', async () => {
    if (rabbitmq === undefined) throw new Error('RabbitMQ did not start');
    const tenant = '0d0d0d0d-0000-4000-8000-00000000000d';
    const malformed = {
      id: '0f000000-0000-4000-8000-000000000003',
      type: 'access.role.changed.v2',
      tenantId: tenant,
      correlationId: 'req-image-malformed',
      occurredAt: '2026-12-15T09:00:02.000Z',
      payload: { ...CREATED_ROLE, roleId: 'not-a-uuid' },
    };
    // A valid event published after it: the consumer handles both, possibly at the same time.
    const sentinel = {
      ...malformed,
      id: '0f000000-0000-4000-8000-000000000004',
      correlationId: 'req-image-sentinel',
      payload: CREATED_ROLE,
    };
    const access = await connectBroker({ url: rabbitmq.url('access') });
    try {
      for (const envelope of [malformed, sentinel]) {
        await access.publish(
          EVENTS_EXCHANGE,
          envelope.type,
          Buffer.from(JSON.stringify(envelope)),
          {
            persistent: true,
            messageId: envelope.id,
            userId: 'access',
            contentType: 'application/json',
          },
        );
      }
    } finally {
      await access.close();
    }
    const logger = createLogger({ name: 'audit-image-it', level: 'silent' });
    const pool = createPool({
      connectionString: database().connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
      applicationName: 'audit-image-it',
      logger,
    });
    try {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const { rows } = await withTenantTransaction(pool, tenant, (client) =>
          client.query<{ event_id: string }>('SELECT event_id FROM audit_records'),
        );
        if (rows.length > 0) {
          expect(rows).toEqual([{ event_id: sentinel.id }]);
          break;
        }
        if (Date.now() > deadline) throw new Error('the sentinel was not recorded');
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      await pool.end();
    }
    // The malformed event reaches the consumer's dead-letter queue, refused at once (no retries).
    const admin = await connect(rabbitmq.url('admin'));
    try {
      const channel = await admin.createChannel();
      const deadline = Date.now() + 20_000;
      for (;;) {
        const message = await channel.get('audit.events.dlq', { noAck: true });
        if (message !== false) {
          expect(message.properties.messageId).toBe(malformed.id);
          expect(message.properties.headers?.['x-dead-letter-reason']).toBe('permanent-error');
          expect(message.properties.headers?.['x-attempt']).toBe(1);
          break;
        }
        if (Date.now() > deadline) throw new Error('nothing in the dead-letter queue');
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      await admin.close();
    }
    // Settled now: the malformed event was dead-lettered and is not among the records.
    const again = createPool({
      connectionString: database().connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
      applicationName: 'audit-image-it',
      logger,
    });
    try {
      const { rows } = await withTenantTransaction(again, tenant, (client) =>
        client.query<{ event_id: string }>('SELECT event_id FROM audit_records'),
      );
      expect(rows).toEqual([{ event_id: sentinel.id }]);
    } finally {
      await again.end();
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
    expect(logs).toContain('"service":"audit"');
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
