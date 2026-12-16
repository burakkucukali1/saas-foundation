import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { TENANCY_EVENTS } from '@workspace/contracts';
import {
  createPool,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import {
  connectBroker,
  EVENTS_EXCHANGE,
  OUTBOX_RELAY_SETTING,
  startConsumer,
  type Consumer,
} from '@workspace/messaging';
import {
  startTestPostgres,
  startTestRabbitMq,
  type TestPostgres,
  type TestRabbitMq,
} from '@workspace/testing';
import { connect } from 'amqplib';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { membershipUseCases } from '../src/application/memberships.ts';
import { SERVICE_NAME } from '../src/config.ts';
import { postgresMembershipWriter } from '../src/infrastructure/postgres-membership-writer.ts';
import {
  MEMBERSHIP_CONSUMER,
  membershipHandlers,
} from '../src/presentation/messaging/membership-handlers.ts';

// The access service's side of provisioning (docs/adr/0015) against a real database and broker:
// tenancy's membership events give and take away roles, once each, and are answered.

const logger = createLogger({ name: 'access-memberships-it', level: 'silent' });
const TENANT = '8d8d8d8d-0000-4000-8000-00000000008d';
const OWNER = 'user-ada';

let postgres: TestPostgres;
let rabbitmq: TestRabbitMq;
let pool: pg.Pool;
let consumer: Consumer;

beforeAll(async () => {
  [postgres, rabbitmq] = await Promise.all([startTestPostgres(), startTestRabbitMq()]);
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME),
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  pool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'access-memberships-it',
    logger,
  });
  consumer = startConsumer({
    pool,
    service: SERVICE_NAME,
    name: MEMBERSHIP_CONSUMER,
    broker: { url: rabbitmq.url(SERVICE_NAME) },
    logger,
    retryDelayMs: 200,
    handlers: membershipHandlers(
      membershipUseCases({ clock: () => new Date(), newId: randomUUID }),
      postgresMembershipWriter,
    ),
  });
  await consumer.ready;
});

afterAll(async () => {
  await consumer.stop();
  await pool.end();
  await Promise.all([postgres.stop(), rabbitmq.stop()]);
});

async function publishAs(user: string, type: string, payload: unknown, id = randomUUID()) {
  const broker = await connectBroker({ url: rabbitmq.url(user) });
  try {
    const envelope = {
      id,
      type,
      tenantId: TENANT,
      correlationId: 'provision-it',
      occurredAt: new Date().toISOString(),
      payload,
    };
    await broker.publish(EVENTS_EXCHANGE, type, Buffer.from(JSON.stringify(envelope)), {
      persistent: true,
      messageId: id,
      userId: user,
      contentType: 'application/json',
    });
  } finally {
    await broker.close();
  }
  return id;
}

function assignments(): Promise<{ subject: string; system_role: string | null }[]> {
  return withTenantTransaction(pool, TENANT, async (client) => {
    const { rows } = await client.query<{ subject: string; system_role: string | null }>(
      'SELECT subject, system_role FROM assignments WHERE scope_type IS NULL ORDER BY subject',
    );
    return rows;
  });
}

function outbox(): Promise<{ type: string; payload: Record<string, unknown> }[]> {
  return withSettingsTransaction(pool, { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<{ type: string; payload: Record<string, unknown> }>(
      'SELECT type, payload FROM outbox ORDER BY occurred_at, type',
    );
    return rows;
  });
}

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() - started > 15_000) return value;
    await sleep(100);
  }
}

describe('the tenancy membership consumer', () => {
  it('gives the first member the owner role once, and answers every delivery of the request', async () => {
    const id = await publishAs('tenancy', TENANCY_EVENTS.memberAdded, {
      subject: OWNER,
      systemRole: 'owner',
    });
    expect(await eventually(assignments, (rows) => rows.length > 0)).toEqual([
      { subject: OWNER, system_role: 'owner' },
    ]);
    const answers = (rows: { type: string; payload: Record<string, unknown> }[]) =>
      rows.filter((row) => row.type === 'access.membership.applied.v1');
    expect(answers(await eventually(outbox, (rows) => answers(rows).length > 0))).toEqual([
      { type: 'access.membership.applied.v1', payload: { subject: OWNER, requestId: id } },
    ]);

    // The same event again (a redelivery) is skipped by the inbox; a new request for the same
    // member is answered, without a second assignment.
    await publishAs(
      'tenancy',
      TENANCY_EVENTS.memberAdded,
      { subject: OWNER, systemRole: 'owner' },
      id,
    );
    const second = await publishAs('tenancy', TENANCY_EVENTS.memberAdded, {
      subject: OWNER,
      systemRole: 'owner',
    });
    const rows = await eventually(outbox, (all) => answers(all).length > 1);
    expect(answers(rows).map((row) => row.payload['requestId'])).toEqual([id, second]);
    expect(rows.filter((row) => row.type === 'access.assignments.changed.v1')).toHaveLength(1);
    expect(await assignments()).toHaveLength(1);
  });

  it('ignores membership events that another service published', async () => {
    // The broker refuses `tenancy.*` routing keys from another user on `events`; another service
    // can still route the type there through an exchange of its own, under its own user id.
    const attacker = await connect(rabbitmq.url('audit'));
    try {
      const channel = await attacker.createConfirmChannel();
      await channel.assertExchange('audit.spoof', 'fanout', { durable: false, autoDelete: true });
      await channel.bindExchange(EVENTS_EXCHANGE, 'audit.spoof', '');
      const forged = {
        id: randomUUID(),
        type: TENANCY_EVENTS.memberAdded,
        tenantId: TENANT,
        correlationId: 'forged',
        occurredAt: new Date().toISOString(),
        payload: { subject: 'user-mallory', systemRole: 'owner' },
      };
      channel.publish(
        'audit.spoof',
        TENANCY_EVENTS.memberAdded,
        Buffer.from(JSON.stringify(forged)),
        { userId: 'audit', messageId: forged.id },
      );
      await channel.waitForConfirms();
      await channel.unbindExchange(EVENTS_EXCHANGE, 'audit.spoof', '');
    } finally {
      await attacker.close();
    }
    // A genuine event afterwards, on the same queue: once it is applied, the forged one was seen.
    await publishAs('tenancy', TENANCY_EVENTS.memberAdded, { subject: 'user-bo' });
    await eventually(outbox, (rows) => rows.some((row) => row.payload['subject'] === 'user-bo'));
    expect((await assignments()).map((row) => row.subject)).toEqual([OWNER]);
  });

  it('takes away everything a removed member had', async () => {
    await publishAs('tenancy', TENANCY_EVENTS.memberRemoved, { subject: OWNER });
    expect(await eventually(assignments, (rows) => rows.length === 0)).toEqual([]);
  });
});
