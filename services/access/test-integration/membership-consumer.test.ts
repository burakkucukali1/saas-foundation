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
const OTHER_TENANT = '9e9e9e9e-0000-4000-8000-00000000009e';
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

interface OutboxRow {
  tenant_id: string;
  type: string;
  payload: Record<string, unknown>;
}

async function publishAs(
  user: string,
  type: string,
  tenantId: string,
  payload: unknown,
  id: string = randomUUID(),
): Promise<string> {
  const broker = await connectBroker({ url: rabbitmq.url(user) });
  try {
    const envelope = {
      id,
      type,
      tenantId,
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

function assignments(tenantId: string): Promise<{ subject: string; system_role: string | null }[]> {
  return withTenantTransaction(pool, tenantId, async (client) => {
    const { rows } = await client.query<{ subject: string; system_role: string | null }>(
      'SELECT subject, system_role FROM assignments WHERE scope_type IS NULL ORDER BY subject',
    );
    return rows;
  });
}

function outbox(tenantId: string): Promise<OutboxRow[]> {
  return withSettingsTransaction(pool, { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<OutboxRow>(
      'SELECT tenant_id, type, payload FROM outbox WHERE tenant_id = $1 ORDER BY occurred_at, type',
      [tenantId],
    );
    return rows;
  });
}

const answers = (rows: OutboxRow[]): OutboxRow[] =>
  rows.filter((row) => row.type === 'access.membership.applied.v1');
const changes = (rows: OutboxRow[]): OutboxRow[] =>
  rows.filter((row) => row.type === 'access.assignments.changed.v1');

async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() - started > 15_000) return value;
    await sleep(100);
  }
}

/** Gives OWNER the owner role in the tenant and waits until it is there. */
async function giveOwner(tenantId: string, version: number): Promise<string> {
  const id = await publishAs('tenancy', TENANCY_EVENTS.memberAdded, tenantId, {
    subject: OWNER,
    version,
    systemRole: 'owner',
  });
  await eventually(
    () => outbox(tenantId),
    (rows) => answers(rows).some((row) => row.payload['requestId'] === id),
  );
  return id;
}

describe('the tenancy membership consumer', () => {
  it('gives the owner role once, and answers each new request but not a redelivery', async () => {
    const tenant = randomUUID();
    const id = await giveOwner(tenant, 1);
    expect(await assignments(tenant)).toEqual([{ subject: OWNER, system_role: 'owner' }]);
    expect(answers(await outbox(tenant))).toEqual([
      {
        tenant_id: tenant,
        type: 'access.membership.applied.v1',
        payload: { subject: OWNER, requestId: id },
      },
    ]);

    // The same event again (a redelivery) is skipped by the inbox; a new request for the same
    // member, with a newer version, is answered without a second assignment.
    await publishAs(
      'tenancy',
      TENANCY_EVENTS.memberAdded,
      tenant,
      { subject: OWNER, version: 1, systemRole: 'owner' },
      id,
    );
    const second = await giveOwner(tenant, 2);
    const rows = await outbox(tenant);
    expect(answers(rows).map((row) => row.payload['requestId'])).toEqual([id, second]);
    expect(changes(rows)).toHaveLength(1);
    expect(await assignments(tenant)).toHaveLength(1);
  });

  it('ignores membership events that another service published', async () => {
    const tenant = randomUUID();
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
        tenantId: tenant,
        correlationId: 'forged',
        occurredAt: new Date().toISOString(),
        payload: { subject: 'user-mallory', version: 1, systemRole: 'owner' },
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
    await giveOwner(tenant, 1);
    expect((await assignments(tenant)).map((row) => row.subject)).toEqual([OWNER]);
  });

  it('takes away everything a removed member had in that tenant, and nothing in another', async () => {
    await giveOwner(TENANT, 1);
    await giveOwner(OTHER_TENANT, 1);
    await publishAs('tenancy', TENANCY_EVENTS.memberRemoved, TENANT, {
      subject: OWNER,
      version: 2,
    });
    expect(
      await eventually(
        () => assignments(TENANT),
        (rows) => rows.length === 0,
      ),
    ).toEqual([]);
    expect(changes(await outbox(TENANT))).toHaveLength(2);
    expect(await assignments(OTHER_TENANT)).toEqual([{ subject: OWNER, system_role: 'owner' }]);
  });

  it('applies membership events by version, not by arrival: a late addition gives nothing back', async () => {
    const tenant = randomUUID();
    await giveOwner(tenant, 1);
    await publishAs('tenancy', TENANCY_EVENTS.memberRemoved, tenant, {
      subject: OWNER,
      version: 3,
    });
    await eventually(
      () => assignments(tenant),
      (rows) => rows.length === 0,
    );
    // An addition older than the removal arrives late (say, after a retry): it changes nothing and
    // is not answered. A newer marker event shows when it has been handled.
    const late = await publishAs('tenancy', TENANCY_EVENTS.memberAdded, tenant, {
      subject: OWNER,
      version: 2,
      systemRole: 'owner',
    });
    const marker = await publishAs('tenancy', TENANCY_EVENTS.memberAdded, tenant, {
      subject: 'user-bo',
      version: 1,
    });
    await eventually(
      () => outbox(tenant),
      (rows) => answers(rows).some((row) => row.payload['requestId'] === marker),
    );
    expect(await assignments(tenant)).toEqual([]);
    expect(answers(await outbox(tenant)).map((row) => row.payload['requestId'])).not.toContain(
      late,
    );
  });
});
