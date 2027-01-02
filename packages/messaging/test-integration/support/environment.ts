import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPool, runMigrations, withSettingsTransaction } from '@workspace/db';
import { createLogger, type Logger } from '@workspace/logger';
import {
  startTestPostgres,
  startTestRabbitMq,
  type TestPostgres,
  type TestRabbitMq,
} from '@workspace/testing';
import { connect, type Channel, type ChannelModel, type GetMessage } from 'amqplib';
import type pg from 'pg';
import { EVENTS_EXCHANGE } from '../../src/topology.ts';
import { OUTBOX_RELAY_SETTING } from '../../src/relay.ts';

// Real PostgreSQL and RabbitMQ, provisioned by the same scripts as the local stack, with the
// messaging migrations of the service template (the files every service carries) and a table for the
// test handlers' effects.

export const SERVICE = 'msgtest';
const TEMPLATE_MIGRATIONS = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  'tooling',
  'service-template',
  'migrations',
);
/** The messaging migrations every service carries, in order. */
const MESSAGING_MIGRATIONS = [
  '1766200000000_create-messaging.sql',
  '1767900000000_add-inbox-event-type.sql',
] as const;
/** How many of them make the schema of before the inbox kept event types (docs/adr/0065). */
export const BEFORE_EVENT_TYPES = 1;

const HANDLED_TABLE = `-- Effects of the test handlers: tenant data like any other.
CREATE TABLE handled (
  tenant_id uuid NOT NULL,
  message_id uuid NOT NULL,
  consumer text NOT NULL,
  PRIMARY KEY (tenant_id, consumer, message_id)
);
ALTER TABLE handled ENABLE ROW LEVEL SECURITY;
ALTER TABLE handled FORCE ROW LEVEL SECURITY;
CREATE POLICY handled_tenant_isolation ON handled
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
`;

export interface TestEnvironment {
  readonly postgres: TestPostgres;
  readonly rabbitmq: TestRabbitMq;
  /** The app role's pool. */
  readonly pool: pg.Pool;
  /** A superuser pool, to look behind row-level security. */
  readonly superuser: pg.Pool;
  /** An administrator connection, for probe queues and queue inspection. */
  readonly admin: ChannelModel;
  readonly adminChannel: Channel;
  stop(): Promise<void>;
}

export const silentLogger: Logger = createLogger({ name: 'messaging-test', level: 'silent' });

export interface CapturedLogs {
  readonly logger: Logger;
  /** The parsed log records so far. */
  records(): Record<string, unknown>[];
  /** The records whose message is `message`. */
  withMessage(message: string): Record<string, unknown>[];
}

/** A logger that keeps its records, to wait for and check what was logged. */
export function capturingLogger(level: 'debug' | 'info' = 'info'): CapturedLogs {
  const lines: string[] = [];
  const logger = createLogger({
    name: 'messaging-test',
    level,
    destination: { write: (line: string) => lines.push(line) },
  });
  const records = (): Record<string, unknown>[] =>
    lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return {
    logger,
    records,
    withMessage: (message) => records().filter((record) => record['msg'] === message),
  };
}

/**
 * Runs the first `count` messaging migrations (default: all) on the database of `service`, with
 * `more` of the test's own. Migrations that ran already are skipped.
 */
export async function migrateMessaging(
  postgres: TestPostgres,
  service: string,
  options: { readonly count?: number; readonly more?: Readonly<Record<string, string>> } = {},
): Promise<void> {
  const directory = mkdtempSync(path.join(tmpdir(), 'messaging-migrations-'));
  try {
    for (const file of MESSAGING_MIGRATIONS.slice(0, options.count)) {
      copyFileSync(path.join(TEMPLATE_MIGRATIONS, file), path.join(directory, file));
    }
    for (const [file, sql] of Object.entries(options.more ?? {})) {
      writeFileSync(path.join(directory, file), sql);
    }
    await runMigrations({
      service,
      connectionString: postgres.connectionString(`${service}_migrator`, service),
      directory,
      logger: silentLogger,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export interface EnvironmentOptions {
  /** More services with a database of their own, not migrated. */
  readonly extraServices?: readonly string[];
  /** False: a broker without the foundation's settings, so without its message size limit. */
  readonly brokerSettings?: boolean;
}

export async function startEnvironment(options: EnvironmentOptions = {}): Promise<TestEnvironment> {
  const [postgres, rabbitmq] = await Promise.all([
    startTestPostgres({ extraServices: [SERVICE, ...(options.extraServices ?? [])] }),
    startTestRabbitMq({ extraServices: [SERVICE], settings: options.brokerSettings ?? true }),
  ]);
  await migrateMessaging(postgres, SERVICE, {
    more: { '1766300000000_create-handled.sql': HANDLED_TABLE },
  });
  const pool = createPool({
    connectionString: postgres.connectionString(`${SERVICE}_app`, SERVICE),
    applicationName: 'messaging-test',
    logger: silentLogger,
  });
  const superuser = createPool({
    connectionString: postgres.connectionString('postgres', SERVICE),
    applicationName: 'messaging-test-superuser',
    logger: silentLogger,
  });
  const admin = await connect(rabbitmq.url('admin'));
  const adminChannel = await admin.createChannel();
  return {
    postgres,
    rabbitmq,
    pool,
    superuser,
    admin,
    adminChannel,
    async stop() {
      await admin.close().catch(() => undefined);
      await pool.end();
      await superuser.end();
      await Promise.all([postgres.stop(), rabbitmq.stop()]);
    },
  };
}

/** An exclusive queue of the administrator that receives every event matching `pattern`. */
export async function probeQueue(channel: Channel, pattern: string): Promise<string> {
  const { queue } = await channel.assertQueue('', { exclusive: true, autoDelete: true });
  await channel.bindQueue(queue, EVENTS_EXCHANGE, pattern);
  return queue;
}

/** Waits for the next message of `queue`, or fails after the timeout. */
export async function nextMessage(
  channel: Channel,
  queue: string,
  timeoutMs = 20_000,
): Promise<GetMessage> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const message = await channel.get(queue, { noAck: true });
    if (message !== false) return message;
    if (Date.now() > deadline)
      throw new Error(`No message in ${queue} after ${String(timeoutMs)} ms`);
    await sleep(50);
  }
}

/** Polls `check` until it returns true, or fails after the timeout. */
export async function eventually(
  check: () => Promise<boolean>,
  description: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}`);
    await sleep(50);
  }
}

/** Outbox rows of all tenants, seen the way the relay sees them. */
export async function outboxCount(pool: pg.Pool): Promise<number> {
  return withSettingsTransaction(pool, { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<{ count: string }>('SELECT count(*) FROM outbox');
    return Number(rows[0]?.count);
  });
}

/** Messages ready in a queue (administrator's view). */
export async function readyCount(channel: Channel, queue: string): Promise<number> {
  return (await channel.checkQueue(queue)).messageCount;
}
