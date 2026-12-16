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
// messaging migration of the service template (the file every service carries) and a table for the
// test handlers' effects.

export const SERVICE = 'msgtest';
const TEMPLATE_MIGRATION = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  'tooling',
  'service-template',
  'migrations',
  '1766200000000_create-messaging.sql',
);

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

export async function startEnvironment(): Promise<TestEnvironment> {
  const [postgres, rabbitmq] = await Promise.all([
    startTestPostgres({ extraServices: [SERVICE] }),
    startTestRabbitMq({ extraServices: [SERVICE] }),
  ]);
  const directory = mkdtempSync(path.join(tmpdir(), 'messaging-migrations-'));
  try {
    copyFileSync(TEMPLATE_MIGRATION, path.join(directory, path.basename(TEMPLATE_MIGRATION)));
    writeFileSync(path.join(directory, '1766300000000_create-handled.sql'), HANDLED_TABLE);
    await runMigrations({
      service: SERVICE,
      connectionString: postgres.connectionString(`${SERVICE}_migrator`, SERVICE),
      directory,
      logger: silentLogger,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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
