import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import {
  startTestMailpit,
  startTestPostgres,
  startTestRabbitMq,
  type TestMailpit,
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
import type pg from 'pg';
import { createLogger } from '@workspace/logger';
import { connectBroker, EVENTS_EXCHANGE } from '@workspace/messaging';
import { SERVICE_NAME } from '../src/config.ts';

// Smoke test of the production image: build it, run the migration step and the service against a
// real database, and check what the image contains. Built with the Docker CLI (BuildKit), which
// applies .dockerignore before reading the context.

const REPO_ROOT = path.join(import.meta.dirname, '..', '..', '..');
const DOCKERFILE = path.join(import.meta.dirname, '..', 'Dockerfile');
const IMAGE = `notification-service:it-${randomBytes(4).toString('hex')}`;
const PORT = 3000;
const NO_TELEMETRY_EXPORT = {
  OTEL_TRACES_EXPORTER: 'none',
  OTEL_METRICS_EXPORTER: 'none',
  OTEL_LOGS_EXPORTER: 'none',
};

let network: StartedNetwork | undefined;
let postgres: TestPostgres | undefined;
let rabbitmq: TestRabbitMq | undefined;
let mailpit: TestMailpit | undefined;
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
  [postgres, rabbitmq, mailpit] = await Promise.all([
    startTestPostgres({ extraServices: [SERVICE_NAME], network }),
    startTestRabbitMq({ extraServices: [SERVICE_NAME], network }),
    startTestMailpit({ network }),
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
      SERVICE_CLIENT_SECRET: 'fictional-notification-client-secret',
      NOTIFIER_CLIENT_SECRET: 'fictional-notifier-client-secret',
      UNSUBSCRIBE_SECRET: 'fictional-unsubscribe-secret-0123456789',
      WEB_APP_ORIGIN: 'https://app.example.test',
      SMTP_URL: mailpit.networkSmtpUrl(),
      SMTP_REQUIRE_TLS: 'false',
      EMAIL_FROM: 'notifications@example.test',
      EMAIL_DISPATCH_INTERVAL_MS: '200',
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
  await mailpit?.stop();
  await postgres?.stop();
  await network?.stop();
  spawnSync('docker', ['image', 'rm', '--force', IMAGE]);
});

async function exec(command: string): Promise<string> {
  if (service === undefined) throw new Error('service did not start');
  const result = await service.exec(['sh', '-c', command]);
  return result.output.trim();
}

// A fictional tenant, and a fictional member who asked for its notifications by email.
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const ALICE = 'user-image-alice';
const BOB = 'user-image-bob';
/** A fixed time for the events: the service does not compare it with its own clock. */
const OCCURRED_AT = '2026-12-19T10:00:00.000Z';

/** Whether the subject has a subscription in the tenant, read through the app role. */
function subscriptionCount(subject: string): Promise<number | null> {
  return withAppPool((pool) =>
    withTenantTransaction(pool, TENANT, async (client) => {
      const result = await client.query('SELECT 1 FROM email_subscriptions WHERE subject = $1', [
        subject,
      ]);
      return result.rowCount;
    }),
  );
}

async function publish(
  publisher: string,
  envelope: { readonly id: string; readonly type: string; readonly [field: string]: unknown },
): Promise<void> {
  if (rabbitmq === undefined) throw new Error('RabbitMQ did not start');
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

async function withAppPool<T>(work: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = createPool({
    connectionString: database().connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'notification-image-it',
    logger: createLogger({ name: 'notification-image-it', level: 'silent' }),
  });
  try {
    return await work(pool);
  } finally {
    await pool.end();
  }
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`not done in time: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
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
    for (const route of ['notifications', 'email-subscription']) {
      const response = await fetch(`${base}/tenants/${TENANT}/${route}`);
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toMatch(/^Bearer/);
    }
  });

  it("emails a subscriber the entitlement service's plan change, and records it sent", async () => {
    if (mailpit === undefined) throw new Error('Mailpit did not start');
    // A subscription as the HTTP operation stores it (the operation is tested with a token in test/).
    await withAppPool((pool) =>
      withTenantTransaction(pool, TENANT, (client) =>
        client.query(
          `INSERT INTO email_subscriptions (tenant_id, subject, address, locale, tenant_name, subscribed_at)
           VALUES ($1, $2, 'alice@example.test', 'en', 'North', now())`,
          [TENANT, ALICE],
        ),
      ),
    );
    const event = {
      id: '0f000000-0000-4000-8000-000000000001',
      type: 'entitlement.plan.changed.v1',
      tenantId: TENANT,
      correlationId: 'req-image-plan',
      occurredAt: OCCURRED_AT,
      payload: { plan: 'standard', previousPlan: 'free' },
    };
    await publish('entitlement', event);
    const messages = await eventually(
      () => mailpit?.messages() ?? Promise.resolve([]),
      (caught) => caught.length > 0,
    );
    expect(messages).toEqual([
      {
        from: 'notifications@example.test',
        fromName: expect.any(String) as string,
        to: ['alice@example.test'],
        subject: 'North: plan changed to standard',
        text: expect.stringContaining('The plan of North changed from free to standard.') as string,
        html: expect.stringContaining('The plan of North changed from free to standard.') as string,
        listUnsubscribe: {
          header: expect.stringMatching(
            /^<https:\/\/app\.example\.test\/api\/unsubscribe\?token=[\w.-]+>$/,
          ) as string,
          post: 'List-Unsubscribe=One-Click',
        },
      },
    ]);
    const deliveries = await eventually(
      () =>
        withAppPool((pool) =>
          withTenantTransaction(pool, TENANT, async (client) => {
            const result = await client.query<{ status: string; attempts: number }>(
              'SELECT status, attempts FROM email_deliveries WHERE notification_id = $1',
              [event.id],
            );
            return result.rows;
          }),
        ),
      (rows) => rows[0]?.status === 'sent',
    );
    expect(deliveries).toEqual([{ status: 'sent', attempts: 1 }]);

    // The email's own link ends the subscription, without an access token (docs/adr/0069).
    const link = /token=([\w.-]+)>/.exec(messages[0]?.listUnsubscribe.header ?? '')?.[1];
    const unsubscribe = (token: string | undefined): Promise<Response> =>
      fetch(`${base}/unsubscribes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      });
    expect((await unsubscribe(`x${link ?? ''}`)).status).toBe(422);
    expect(await subscriptionCount(ALICE)).toBe(1);
    expect((await unsubscribe(link)).status).toBe(204);
    expect(await subscriptionCount(ALICE)).toBe(0);
  });

  it('ends a subscription when the tenancy service says the member left', async () => {
    // Its own subscriber, so the test does not depend on the one above.
    await withAppPool((pool) =>
      withTenantTransaction(pool, TENANT, (client) =>
        client.query(
          `INSERT INTO email_subscriptions (tenant_id, subject, address, locale, tenant_name, subscribed_at)
           VALUES ($1, $2, 'bob@example.test', 'en', 'North', now())`,
          [TENANT, BOB],
        ),
      ),
    );
    expect(await subscriptionCount(BOB)).toBe(1);
    await publish('tenancy', {
      id: '0f000000-0000-4000-8000-000000000002',
      type: 'tenancy.member.removed.v1',
      tenantId: TENANT,
      correlationId: 'req-image-left',
      occurredAt: OCCURRED_AT,
      payload: { subject: BOB, version: 2 },
    });
    expect(
      await eventually(
        () => subscriptionCount(BOB),
        (count) => count === 0,
      ),
    ).toBe(0);
    // The removal is kept, so a late member.added of an older version changes nothing.
    const membership = await withAppPool((pool) =>
      withTenantTransaction(pool, TENANT, async (client) => {
        const result = await client.query<{ version: string; present: boolean }>(
          'SELECT version::text, present FROM memberships WHERE subject = $1',
          [BOB],
        );
        return result.rows;
      }),
    );
    expect(membership).toEqual([{ version: '2', present: false }]);
  });

  it('keeps a subscription, and tries the event again, while the access service gives no answer', async () => {
    const carol = 'user-image-carol';
    await withAppPool((pool) =>
      withTenantTransaction(pool, TENANT, (client) =>
        client.query(
          `INSERT INTO email_subscriptions (tenant_id, subject, address, locale, tenant_name, subscribed_at)
           VALUES ($1, $2, 'carol@example.test', 'en', 'North', now())`,
          [TENANT, carol],
        ),
      ),
    );
    const id = '0f000000-0000-4000-8000-000000000004';
    await publish('access', {
      id,
      type: 'access.assignments.changed.v1',
      tenantId: TENANT,
      correlationId: 'req-image-access',
      occurredAt: OCCURRED_AT,
      payload: { subject: carol },
    });
    const retried = await eventually(
      () =>
        Promise.resolve(
          serviceLogs
            .join('')
            .split('\n')
            .filter((line) => line.includes(id) && line.includes('will retry')),
        ),
      (lines) => lines.length > 0,
    );
    expect(retried[0]).toContain('"consumer":"notification.access-changes"');
    expect(await subscriptionCount(carol)).toBe(1);
  });

  it('dead-letters an event outside its contract and stores nothing of it', async () => {
    if (rabbitmq === undefined) throw new Error('RabbitMQ did not start');
    const malformed = {
      id: '0f000000-0000-4000-8000-000000000003',
      type: 'entitlement.limit.reached.v1',
      tenantId: TENANT,
      correlationId: 'req-image-malformed',
      occurredAt: '2026-12-19T09:00:02.000Z',
      payload: { meter: 'members', limit: 'three', used: 3 },
    };
    await publish('entitlement', malformed);
    const admin = await connect(rabbitmq.url('admin'));
    try {
      const channel = await admin.createChannel();
      const deadline = Date.now() + 20_000;
      for (;;) {
        const message = await channel.get('notification.events.dlq', { noAck: true });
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
    const stored = await withAppPool((pool) =>
      withTenantTransaction(pool, TENANT, async (client) => {
        const result = await client.query('SELECT id FROM notifications WHERE id = $1', [
          malformed.id,
        ]);
        return result.rowCount;
      }),
    );
    expect(stored).toBe(0);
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
    expect(logs).toContain('"service":"notification"');
    expect(logs).toContain('server listening');
    expect(logs).not.toContain('postgres://');
    expect(logs).not.toContain('amqp://');
    // Logs carry no personal data: no address, and no text of an email.
    expect(logs).not.toContain('alice@example.test');
    expect(logs).not.toContain('bob@example.test');
    expect(logs).not.toContain('plan changed to');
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
