import { randomUUID } from 'node:crypto';
import {
  createPool,
  withSettingsTransaction,
  withTenantTransaction,
  withTransaction,
} from '@workspace/db';
import type { Logger } from '@workspace/logger';
import { connect } from 'amqplib';
import { z } from 'zod';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { connectBroker } from '../src/broker.ts';
import {
  ATTEMPT_HEADER,
  DEAD_LETTER_REASON_HEADER,
  ERROR_NAME_HEADER,
  eventHandler,
  PermanentEventError,
  PUBLISHER_HEADER,
  startConsumer,
  type Consumer,
  type ConsumerOptions,
} from '../src/consumer.ts';
import { MAX_MESSAGE_BYTES, type EventEnvelope } from '../src/envelope.ts';
import { recordInInbox } from '../src/inbox.ts';
import { enqueueEvent } from '../src/outbox.ts';
import {
  OUTBOX_RELAY_SETTING,
  startOutboxRelay,
  type OutboxRelay,
  type OutboxRelayOptions,
} from '../src/relay.ts';
import { EVENTS_EXCHANGE } from '../src/topology.ts';
import {
  BEFORE_EVENT_TYPES,
  capturingLogger,
  eventually,
  migrateMessaging,
  nextMessage,
  outboxCount,
  probeQueue,
  readyCount,
  SERVICE,
  silentLogger,
  startEnvironment,
  type TestEnvironment,
} from './support/environment.ts';
import { startTcpProxy } from './support/tcp-proxy.ts';

// The acceptance criteria of the messaging foundation (docs/adr/0012), against real PostgreSQL and
// RabbitMQ: outbox atomicity, delivery after a broker outage, deduplication, retries and the
// dead-letter queue, and the publisher checks. Correlation in logs and traces: tracing.test.ts.
// Every test stops its relays and consumers, so no other test's consumer takes its messages.

const TYPE = `${SERVICE}.widget.created.v1`;
/** A service whose database is upgraded in a test. */
const UPGRADED = 'upgradetest';
const TENANT_A = '0b7e2b8e-7c1a-4f61-9a44-3f1c2d5e6a01';
const TENANT_B = '5d0c8f3a-2e9b-4b7d-8c16-9e4f7a1b2c02';

let env: TestEnvironment;
const stoppers: (() => Promise<void>)[] = [];
/** Queues a test declared (consumers and probes), deleted after it. */
const queues: string[] = [];

beforeAll(async () => {
  env = await startEnvironment({ extraServices: [UPGRADED] });
});

// Also on failure: one test's leftovers (outbox rows, queues, bindings) never reach the next.
afterEach(async () => {
  for (const stop of stoppers.splice(0).reverse()) await stop().catch(() => undefined);
  for (const queue of queues.splice(0)) await env.adminChannel.deleteQueue(queue);
  await env.superuser.query('DELETE FROM outbox');
  await env.superuser.query('DELETE FROM inbox');
  await env.superuser.query('DELETE FROM handled');
});

/** A probe queue that the test cleans up. */
async function newProbe(pattern: string): Promise<string> {
  const queue = await probeQueue(env.adminChannel, pattern);
  queues.push(queue);
  return queue;
}

function consumerQueues(name: string): void {
  const queue = `${SERVICE}.${name}`;
  queues.push(queue, `${queue}.retry`, `${queue}.dlq`);
}

afterAll(async () => {
  await env.stop();
});

function relay(
  brokerUrl = env.rabbitmq.url(SERVICE),
  options: Partial<Pick<OutboxRelayOptions, 'batchSize'>> & { logger?: Logger } = {},
): OutboxRelay {
  const started = startOutboxRelay({
    pool: env.pool,
    service: SERVICE,
    broker: { url: brokerUrl, connectTimeoutMs: 2000, confirmTimeoutMs: 2000 },
    logger: silentLogger,
    pollIntervalMs: 50,
    retryDelayMs: 100,
    ...options,
  });
  stoppers.push(() => started.stop());
  return started;
}

function consumer(
  options: Partial<ConsumerOptions> & Pick<ConsumerOptions, 'name' | 'handlers'>,
): Consumer {
  if (!queues.includes(`${SERVICE}.${options.name}`)) consumerQueues(options.name);
  const started = startConsumer({
    pool: env.pool,
    broker: { url: env.rabbitmq.url(SERVICE), connectTimeoutMs: 2000, confirmTimeoutMs: 2000 },
    logger: silentLogger,
    service: SERVICE,
    retryDelayMs: 100,
    reconnectDelayMs: 100,
    ...options,
  });
  stoppers.push(() => started.stop());
  return started;
}

/** Writes one event in a committed tenant transaction. */
async function commitEvent(tenantId: string, payload: unknown = { widgetId: randomUUID() }) {
  return withTenantTransaction(env.pool, tenantId, (client) =>
    enqueueEvent(client, { type: TYPE, tenantId, correlationId: `req-${randomUUID()}`, payload }),
  );
}

/**
 * Publishes an envelope straight to the exchange, as the relay would (for duplicates and poison):
 * under the service's validated user id unless `userId` is null.
 */
async function publishRaw(
  content: Buffer,
  messageId: string = randomUUID(),
  { type = TYPE, userId = SERVICE }: { type?: string; userId?: string | null } = {},
): Promise<void> {
  const broker = await connectBroker({ url: env.rabbitmq.url(SERVICE) });
  try {
    await broker.publish(EVENTS_EXCHANGE, type, content, {
      persistent: true,
      messageId,
      ...(userId === null ? {} : { userId }),
    });
  } finally {
    await broker.close();
  }
}

function envelope(overrides: Partial<EventEnvelope> = {}): EventEnvelope {
  return {
    id: randomUUID(),
    type: TYPE,
    tenantId: TENANT_A,
    correlationId: `req-${randomUUID()}`,
    occurredAt: new Date().toISOString(),
    payload: { widgetId: randomUUID() },
    ...overrides,
  };
}

/** Rows of the test handlers, all tenants (superuser, behind row-level security). */
async function handledRows(consumerName: string): Promise<{ message_id: string }[]> {
  const { rows } = await env.superuser.query<{ message_id: string }>(
    'SELECT message_id FROM handled WHERE consumer = $1',
    [consumerName],
  );
  return rows;
}

const widgetPayload = z.object({ widgetId: z.uuid() });

/** A handler that records the event in `handled`, in the event's tenant transaction. */
function recordingHandler(consumerName: string) {
  return eventHandler(widgetPayload, async (event, { client }) => {
    await client.query(
      'INSERT INTO handled (tenant_id, message_id, consumer) VALUES ($1, $2, $3)',
      [event.tenantId, event.id, consumerName],
    );
  });
}

describe('transactional outbox', () => {
  it('publishes nothing for a rolled-back transaction, and the event of a committed one', async () => {
    const probe = await newProbe(TYPE);
    const outbox = relay();
    const rolledBack = randomUUID();
    await expect(
      withTenantTransaction(env.pool, TENANT_A, async (client) => {
        await enqueueEvent(client, {
          id: rolledBack,
          type: TYPE,
          tenantId: TENANT_A,
          correlationId: 'req-rolled-back',
          payload: { widgetId: randomUUID() },
        });
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');

    const committed = await commitEvent(TENANT_A);
    const message = await nextMessage(env.adminChannel, probe);
    expect(message.properties.messageId).toBe(committed.id);
    expect(JSON.parse(message.content.toString('utf8'))).toEqual(committed);
    // Nothing else arrives: the rolled-back event never existed.
    await outbox.publishPending();
    expect(await env.adminChannel.get(probe, { noAck: true })).toBe(false);
    expect(await outboxCount(env.pool)).toBe(0);
    await outbox.stop();
  });

  it('accepts outbox rows only for the tenant of the transaction, and hides them from it', async () => {
    const event = {
      type: TYPE,
      tenantId: TENANT_B,
      correlationId: 'req-1',
      payload: {},
    };
    // No tenant context at all.
    await expect(
      withTransaction(env.pool, (client) => enqueueEvent(client, event)),
    ).rejects.toThrow(/row-level security/);
    // Another tenant's context.
    await expect(
      withTenantTransaction(env.pool, TENANT_A, (client) => enqueueEvent(client, event)),
    ).rejects.toThrow(/row-level security/);
    // Its own tenant can write but not read back, change or delete outbox rows.
    const seen = await withTenantTransaction(env.pool, TENANT_B, async (client) => {
      await enqueueEvent(client, event);
      const selected = await client.query('SELECT * FROM outbox');
      const updated = await client.query('UPDATE outbox SET parked_at = now()');
      const deleted = await client.query('DELETE FROM outbox');
      return { selected: selected.rowCount, updated: updated.rowCount, deleted: deleted.rowCount };
    });
    expect(seen).toEqual({ selected: 0, updated: 0, deleted: 0 });
    const { rows } = await env.superuser.query<{ tenant_id: string }>(
      'DELETE FROM outbox RETURNING tenant_id',
    );
    expect(rows).toEqual([{ tenant_id: TENANT_B }]);
    // The relay's setting opens rows to read, park and delete, never to write new ones.
    await expect(
      withSettingsTransaction(env.pool, { [OUTBOX_RELAY_SETTING]: 'on' }, (client) =>
        enqueueEvent(client, event),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("keeps each tenant's inbox rows to that tenant", async () => {
    const messageId = randomUUID();
    await withTenantTransaction(env.pool, TENANT_A, (client) =>
      client.query('INSERT INTO inbox (tenant_id, consumer, message_id) VALUES ($1, $2, $3)', [
        TENANT_A,
        `${SERVICE}.isolation`,
        messageId,
      ]),
    );
    const seen = await withTenantTransaction(env.pool, TENANT_B, async (client) => {
      const { rowCount } = await client.query('SELECT 1 FROM inbox WHERE message_id = $1', [
        messageId,
      ]);
      return rowCount;
    });
    expect(seen).toBe(0);
    await expect(
      withTenantTransaction(env.pool, TENANT_B, (client) =>
        client.query('INSERT INTO inbox (tenant_id, consumer, message_id) VALUES ($1, $2, $3)', [
          TENANT_A,
          `${SERVICE}.isolation`,
          randomUUID(),
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('records a message in the inbox once, and forgets it when the transaction rolls back', async () => {
    const entry = {
      tenantId: TENANT_A,
      consumer: `${SERVICE}.direct`,
      messageId: randomUUID(),
      eventType: TYPE,
    };
    await expect(
      withTenantTransaction(env.pool, TENANT_A, async (client) => {
        expect(await recordInInbox(client, entry)).toBe(true);
        throw new Error('rolled back on purpose');
      }),
    ).rejects.toThrow('rolled back on purpose');
    const first = await withTenantTransaction(env.pool, TENANT_A, (client) =>
      recordInInbox(client, entry),
    );
    const again = await withTenantTransaction(env.pool, TENANT_A, (client) =>
      recordInInbox(client, entry),
    );
    expect([first, again]).toEqual([true, false]);
    // The same id under another type is another message.
    const other = await withTenantTransaction(env.pool, TENANT_A, (client) =>
      recordInInbox(client, { ...entry, eventType: 'access.widget.created.v1' }),
    );
    expect(other).toBe(true);
  });

  it('keeps what was handled before the inbox had event types, whatever the type is now', async () => {
    await migrateMessaging(env.postgres, UPGRADED, { count: BEFORE_EVENT_TYPES });
    const pool = createPool({
      connectionString: env.postgres.connectionString(`${UPGRADED}_app`, UPGRADED),
      applicationName: 'messaging-test-upgrade',
      logger: silentLogger,
    });
    stoppers.push(() => pool.end());
    const consumerName = `${UPGRADED}.events`;
    /** What the version before runs for a message. */
    const handledByOldVersion = (messageId: string) =>
      withTenantTransaction(pool, TENANT_A, (client) =>
        client.query(
          `INSERT INTO inbox (tenant_id, consumer, message_id) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [TENANT_A, consumerName, messageId],
        ),
      );
    const record = (messageId: string, eventType: string) =>
      withTenantTransaction(pool, TENANT_A, (client) =>
        recordInInbox(client, { tenantId: TENANT_A, consumer: consumerName, messageId, eventType }),
      );
    const [before, during, after] = [randomUUID(), randomUUID(), randomUUID()];
    await handledByOldVersion(before);

    await migrateMessaging(env.postgres, UPGRADED);

    expect(await record(before, TYPE)).toBe(false);
    expect(await record(before, 'access.widget.created.v1')).toBe(false);
    // An instance of the version before still runs while the others are replaced.
    await handledByOldVersion(during);
    expect(await record(during, TYPE)).toBe(false);
    expect([await record(after, TYPE), await record(after, TYPE)]).toEqual([true, false]);
    const { rows } = await withTenantTransaction(pool, TENANT_A, (client) =>
      client.query<{ message_id: string; event_type: string }>(
        'SELECT message_id, event_type FROM inbox',
      ),
    );
    // Handled by one consumer, it is still new to another.
    const elsewhere = await withTenantTransaction(pool, TENANT_A, (client) =>
      recordInInbox(client, {
        tenantId: TENANT_A,
        consumer: `${UPGRADED}.other`,
        messageId: before,
        eventType: TYPE,
      }),
    );
    expect(elsewhere).toBe(true);
    expect(new Map(rows.map((row) => [row.message_id, row.event_type]))).toEqual(
      new Map([
        [before, ''],
        [during, ''],
        [after, TYPE],
      ]),
    );
  });

  it('delivers an event committed while the broker was down once it is back', async () => {
    const probe = await newProbe(TYPE);
    const proxy = await startTcpProxy({ host: env.rabbitmq.host, port: env.rabbitmq.port });
    stoppers.push(() => proxy.close());
    const consumerName = 'outage';
    consumerQueues(consumerName);
    const proxied = `amqp://${SERVICE}:${new URL(env.rabbitmq.url(SERVICE)).password}@127.0.0.1:${String(proxy.port)}`;
    const logs = capturingLogger();
    const outbox = relay(proxied, { logger: logs.logger });
    const handling = startConsumer({
      pool: env.pool,
      broker: { url: proxied, connectTimeoutMs: 2000, confirmTimeoutMs: 2000 },
      logger: silentLogger,
      service: SERVICE,
      name: consumerName,
      handlers: { [TYPE]: recordingHandler(`${SERVICE}.${consumerName}`) },
      reconnectDelayMs: 100,
    });
    stoppers.push(() => handling.stop());
    await handling.ready;

    await proxy.stop();
    const event = await commitEvent(TENANT_B);
    // The relay keeps failing while the broker is away; the event waits in the outbox.
    await eventually(
      () => Promise.resolve(logs.withMessage('outbox relay failed; retrying').length >= 2),
      'relay failed twice while the broker was away',
    );
    expect(await outboxCount(env.pool)).toBe(1);
    expect(await readyCount(env.adminChannel, probe)).toBe(0);

    await proxy.start();
    const message = await nextMessage(env.adminChannel, probe);
    expect(message.properties.messageId).toBe(event.id);
    await eventually(async () => (await outboxCount(env.pool)) === 0, 'outbox emptied');
    // The consumer reconnected by itself and handled the event.
    await eventually(
      async () => (await handledRows(`${SERVICE}.${consumerName}`)).length === 1,
      'consumer handled the event after the outage',
    );
    await outbox.stop();
  });
});

describe('idempotent consumer', () => {
  it('processes a duplicate delivery once', async () => {
    const name = 'dedupe';
    const queue = `${SERVICE}.${name}`;
    const logs = capturingLogger();
    const handling = consumer({
      name,
      handlers: { [TYPE]: recordingHandler(queue) },
      logger: logs.logger,
    });
    await handling.ready;

    const event = envelope();
    const content = Buffer.from(JSON.stringify(event));
    await publishRaw(content, event.id);
    await publishRaw(content, event.id);

    await eventually(
      () => Promise.resolve(logs.withMessage('duplicate event skipped').length === 1),
      'second delivery skipped',
    );
    expect(await handledRows(queue)).toEqual([{ message_id: event.id }]);
    const inbox = await env.superuser.query('SELECT 1 FROM inbox WHERE consumer = $1', [queue]);
    expect(inbox.rowCount).toBe(1);
    expect(await readyCount(env.adminChannel, queue)).toBe(0);
  });
});

describe('retries and dead-letter queue', () => {
  it('moves a message that keeps failing to the dead-letter queue after the last attempt', async () => {
    const name = 'poison';
    const queue = `${SERVICE}.${name}`;
    let calls = 0;
    const handling = consumer({
      name,
      maxAttempts: 3,
      handlers: {
        [TYPE]: eventHandler(widgetPayload, async (event, { client }) => {
          calls += 1;
          // Written, then rolled back with the failure: the inbox row too.
          await client.query(
            'INSERT INTO handled (tenant_id, message_id, consumer) VALUES ($1, $2, $3)',
            [event.tenantId, event.id, queue],
          );
          throw new Error('handler always fails');
        }),
      },
    });
    await handling.ready;
    const event = envelope();
    await publishRaw(Buffer.from(JSON.stringify(event)), event.id);

    const dead = await nextMessage(env.adminChannel, `${queue}.dlq`);
    expect(calls).toBe(3);
    expect(dead.properties.messageId).toBe(event.id);
    expect(dead.properties.headers).toMatchObject({
      [ATTEMPT_HEADER]: 3,
      [DEAD_LETTER_REASON_HEADER]: 'attempts-exhausted',
      [ERROR_NAME_HEADER]: 'Error',
    });
    expect(JSON.parse(dead.content.toString('utf8'))).toEqual(event);
    expect(await handledRows(queue)).toEqual([]);
    const inbox = await env.superuser.query('SELECT 1 FROM inbox WHERE consumer = $1', [queue]);
    expect(inbox.rowCount).toBe(0);
    expect(await readyCount(env.adminChannel, queue)).toBe(0);
    expect(await readyCount(env.adminChannel, `${queue}.retry`)).toBe(0);
  });

  it('dead-letters at once what no retry can fix: an invalid envelope, a payload against the schema, a permanent error', async () => {
    const name = 'permanent';
    const queue = `${SERVICE}.${name}`;
    let calls = 0;
    const handling = consumer({
      name,
      maxAttempts: 5,
      handlers: {
        [TYPE]: eventHandler(widgetPayload, async (event) => {
          calls += 1;
          if (event.payload.widgetId.startsWith('0')) throw new PermanentEventError('refused');
          await Promise.resolve();
        }),
      },
    });
    await handling.ready;
    await publishRaw(Buffer.from('not json'));
    await publishRaw(Buffer.from(JSON.stringify(envelope({ payload: { widgetId: 'no-uuid' } }))));
    await publishRaw(
      Buffer.from(
        JSON.stringify(envelope({ payload: { widgetId: '0e6c1a52-0a4e-4d8f-9a3b-6c2d1e0f9a03' } })),
      ),
    );

    const reasons: unknown[] = [];
    for (let index = 0; index < 3; index += 1) {
      const dead = await nextMessage(env.adminChannel, `${queue}.dlq`);
      expect(dead.properties.headers?.[ATTEMPT_HEADER]).toBe(1);
      reasons.push(dead.properties.headers?.[DEAD_LETTER_REASON_HEADER]);
    }
    expect(reasons.sort()).toEqual(['invalid-envelope', 'permanent-error', 'permanent-error']);
    expect(calls).toBe(1);
  });

  it('retries a transient failure and then succeeds', async () => {
    const name = 'transient';
    const queue = `${SERVICE}.${name}`;
    let calls = 0;
    const handling = consumer({
      name,
      maxAttempts: 3,
      handlers: {
        [TYPE]: eventHandler(widgetPayload, async (event, { client }) => {
          calls += 1;
          if (calls < 3) throw new Error('not yet');
          await client.query(
            'INSERT INTO handled (tenant_id, message_id, consumer) VALUES ($1, $2, $3)',
            [event.tenantId, event.id, queue],
          );
        }),
      },
    });
    await handling.ready;
    const event = envelope();
    await publishRaw(Buffer.from(JSON.stringify(event)), event.id);
    await eventually(
      async () => (await handledRows(queue)).length === 1,
      'third attempt succeeded',
    );
    expect(calls).toBe(3);
    expect(await readyCount(env.adminChannel, `${queue}.dlq`)).toBe(0);
  });
});

describe('outbox relay', () => {
  it('parks rows it can never publish, still publishes their neighbours, and skips them later', async () => {
    const probe = await newProbe(`${SERVICE}.#`);
    // Three rows in one batch; the middle one names another service, which the broker would refuse.
    const [first, foreign, last] = await withTenantTransaction(
      env.pool,
      TENANT_A,
      async (client) => [
        await enqueueEvent(client, {
          type: TYPE,
          tenantId: TENANT_A,
          correlationId: 'req-a',
          payload: {},
        }),
        await enqueueEvent(client, {
          type: 'tenancy.widget.created.v1',
          tenantId: TENANT_A,
          correlationId: 'req-b',
          payload: {},
        }),
        await enqueueEvent(client, {
          type: TYPE,
          tenantId: TENANT_A,
          correlationId: 'req-c',
          payload: {},
        }),
      ],
    );
    // A malformed row: trace context values must be strings (only the superuser can write one).
    const malformed = randomUUID();
    await env.superuser.query(
      `INSERT INTO outbox (tenant_id, id, type, payload, correlation_id, trace_context, occurred_at)
       VALUES ($1, $2, $3, '{}', 'req-d', '{"traceparent": 1}', now())`,
      [TENANT_A, malformed, TYPE],
    );
    // A message over the broker's limit, which would close the channel under the others. enqueueEvent
    // refuses such a payload; the table alone would take it.
    const large = randomUUID();
    await env.superuser.query(
      `INSERT INTO outbox (tenant_id, id, type, payload, correlation_id, occurred_at)
       VALUES ($1, $2, $3, jsonb_build_object('text', repeat('x', $4::int)), 'req-e', now())`,
      [TENANT_A, large, TYPE, MAX_MESSAGE_BYTES],
    );
    const logs = capturingLogger();
    const firstRelay = relay(undefined, { logger: logs.logger });

    const delivered = [
      (await nextMessage(env.adminChannel, probe)).properties.messageId,
      (await nextMessage(env.adminChannel, probe)).properties.messageId,
    ];
    expect(delivered.sort()).toEqual([first.id, last.id].sort());
    await eventually(async () => (await outboxCount(env.pool)) === 3, 'only parked rows left');
    const parkedRows = async () =>
      (
        await env.superuser.query<{ id: string; parked_at: Date | null }>(
          'SELECT id, parked_at FROM outbox ORDER BY id',
        )
      ).rows;
    const parked = await parkedRows();
    expect(parked.map((row) => row.id)).toEqual([foreign.id, large, malformed].sort());
    expect(parked.every((row) => row.parked_at !== null)).toBe(true);
    expect(
      logs
        .withMessage('outbox row can never be published; parked')
        .map((record) => [record['messageId'], record['reason']])
        .sort(),
    ).toEqual(
      [
        [foreign.id, 'type of another service (tenancy.widget.created.v1)'],
        [large, expect.stringMatching(/^message too large \(\d+ bytes\)$/)],
        [malformed, 'malformed row'],
      ].sort(),
    );

    // Parked rows stay out of later batches: nothing published, parked or failed again.
    await firstRelay.stop();
    const laterLogs = capturingLogger();
    const later = relay(undefined, { logger: laterLogs.logger });
    expect(await later.publishPending()).toBe(0);
    expect(await later.publishPending()).toBe(0);
    expect(laterLogs.withMessage('outbox row can never be published; parked')).toEqual([]);
    expect(laterLogs.withMessage('outbox relay failed; retrying')).toEqual([]);
    expect(await parkedRows()).toEqual(parked);
    expect(await readyCount(env.adminChannel, probe)).toBe(0);
  });

  it('skips rows another relay has locked instead of waiting for them', async () => {
    const probeQueueName = await newProbe(TYPE);
    const events = [];
    for (let index = 0; index < 5; index += 1) events.push(await commitEvent(TENANT_A));
    const [locked, ...others] = events;
    if (locked === undefined) throw new Error('no events');
    // Another relay's batch, holding one row while this relay works.
    await withSettingsTransaction(env.pool, { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
      await client.query('SELECT 1 FROM outbox WHERE id = $1 FOR UPDATE', [locked.id]);
      relay();
      const received = new Set<unknown>();
      while (received.size < others.length) {
        received.add((await nextMessage(env.adminChannel, probeQueueName)).properties.messageId);
      }
      expect(received).toEqual(new Set(others.map((event) => event.id)));
    });
    // Released: the relay publishes the last row too.
    const last = await nextMessage(env.adminChannel, probeQueueName);
    expect(last.properties.messageId).toBe(locked.id);
  });

  it('publishes every event exactly once with several relays at work', async () => {
    const probe = await newProbe(TYPE);
    const ids = new Set<string>();
    for (let index = 0; index < 30; index += 1) {
      ids.add((await commitEvent(index % 2 === 0 ? TENANT_A : TENANT_B)).id);
    }
    relay(undefined, { batchSize: 4 });
    relay(undefined, { batchSize: 4 });
    relay(undefined, { batchSize: 4 });

    const received: string[] = [];
    while (received.length < ids.size) {
      const messageId: unknown = (await nextMessage(env.adminChannel, probe)).properties.messageId;
      received.push(String(messageId));
    }
    await eventually(async () => (await outboxCount(env.pool)) === 0, 'outbox emptied');
    expect(new Set(received)).toEqual(ids);
    expect(received).toHaveLength(ids.size);
    expect(await readyCount(env.adminChannel, probe)).toBe(0);
  });
});

describe('publisher checks', () => {
  it('dead-letters a message without a validated publisher', async () => {
    const name = 'anonymous';
    const queue = `${SERVICE}.${name}`;
    let calls = 0;
    const handling = consumer({
      name,
      handlers: {
        [TYPE]: eventHandler(widgetPayload, async () => {
          calls += 1;
          await Promise.resolve();
        }),
      },
    });
    await handling.ready;
    const event = envelope();
    await publishRaw(Buffer.from(JSON.stringify(event)), event.id, { userId: null });

    const dead = await nextMessage(env.adminChannel, `${queue}.dlq`);
    expect(dead.properties.messageId).toBe(event.id);
    expect(dead.properties.headers).toMatchObject({
      [DEAD_LETTER_REASON_HEADER]: 'untrusted-publisher',
      // Empty, so that a replay from the dead-letter queue is not trusted either.
      [PUBLISHER_HEADER]: '',
    });
    expect(calls).toBe(0);
  });

  it("dead-letters an event another service routed into the exchange under this service's type", async () => {
    const name = 'spoofed';
    const queue = `${SERVICE}.${name}`;
    let calls = 0;
    const handling = consumer({
      name,
      handlers: {
        [TYPE]: eventHandler(widgetPayload, async () => {
          calls += 1;
          await Promise.resolve();
        }),
      },
    });
    await handling.ready;
    // The topic permission covers only publishing to `events` itself: another service may bind its
    // own exchange to `events` and publish there with any routing key (docs/adr/0012).
    const attacker = await connect(env.rabbitmq.url('access'));
    stoppers.push(() => attacker.close());
    const channel = await attacker.createConfirmChannel();
    await channel.assertExchange('access.relay', 'fanout', { durable: false, autoDelete: true });
    await channel.bindExchange(EVENTS_EXCHANGE, 'access.relay', '');
    stoppers.push(async () => {
      await channel.unbindExchange(EVENTS_EXCHANGE, 'access.relay', '');
    });
    const event = envelope();
    channel.publish('access.relay', TYPE, Buffer.from(JSON.stringify(event)), {
      messageId: event.id,
      userId: 'access',
      // Forged: these headers are trusted only on the consumer's own retries.
      headers: { [PUBLISHER_HEADER]: SERVICE, [ATTEMPT_HEADER]: 99 },
    });
    await channel.waitForConfirms();

    const dead = await nextMessage(env.adminChannel, `${queue}.dlq`);
    expect(dead.properties.messageId).toBe(event.id);
    expect(dead.properties.headers).toMatchObject({
      [DEAD_LETTER_REASON_HEADER]: 'untrusted-publisher',
      [PUBLISHER_HEADER]: 'access',
      [ATTEMPT_HEADER]: 1,
    });
    expect(calls).toBe(0);
  });

  it("counts the attempts of another service's event from one, whatever headers it carries", async () => {
    const name = 'foreign';
    const queue = `${SERVICE}.${name}`;
    const foreignType = 'access.widget.created.v1';
    let calls = 0;
    const handling = consumer({
      name,
      maxAttempts: 3,
      handlers: {
        [foreignType]: eventHandler(widgetPayload, async () => {
          calls += 1;
          await Promise.resolve();
          throw new Error('handler always fails');
        }),
      },
    });
    await handling.ready;
    const publisher = await connectBroker({ url: env.rabbitmq.url('access') });
    stoppers.push(() => publisher.close());
    const event = envelope({ type: foreignType });
    await publisher.publish(EVENTS_EXCHANGE, foreignType, Buffer.from(JSON.stringify(event)), {
      messageId: event.id,
      userId: 'access',
      headers: { [ATTEMPT_HEADER]: 99, [PUBLISHER_HEADER]: SERVICE },
    });

    const dead = await nextMessage(env.adminChannel, `${queue}.dlq`);
    expect(calls).toBe(3);
    expect(dead.properties.headers).toMatchObject({
      [DEAD_LETTER_REASON_HEADER]: 'attempts-exhausted',
      [ATTEMPT_HEADER]: 3,
      [PUBLISHER_HEADER]: 'access',
    });
  });

  it('refuses a genuine event that a queue of another service dead-lettered back into the exchange', async () => {
    const name = 'replayed';
    const queue = `${SERVICE}.${name}`;
    const handling = consumer({ name, handlers: { [TYPE]: recordingHandler(queue) } });
    await handling.ready;
    // Another service holds copies of this service's events and lets them expire into `events`
    // again; dead-lettering keeps the original user_id.
    const attacker = await connect(env.rabbitmq.url('access'));
    stoppers.push(() => attacker.close());
    const channel = await attacker.createChannel();
    await channel.assertQueue('access.hold', {
      durable: true,
      arguments: { 'x-message-ttl': 300, 'x-dead-letter-exchange': EVENTS_EXCHANGE },
    });
    stoppers.push(async () => {
      await channel.deleteQueue('access.hold');
    });
    await channel.bindQueue('access.hold', EVENTS_EXCHANGE, TYPE);
    const event = envelope();
    await publishRaw(Buffer.from(JSON.stringify(event)), event.id);

    const dead = await nextMessage(env.adminChannel, `${queue}.dlq`);
    expect(dead.properties.messageId).toBe(event.id);
    expect(dead.properties.headers?.[DEAD_LETTER_REASON_HEADER]).toBe('foreign-dead-letter');
    // The genuine delivery was handled, once.
    expect(await handledRows(queue)).toEqual([{ message_id: event.id }]);
  });

  it('handles a genuine event although another service published its own event under the same id', async () => {
    const name = 'taken-id';
    const foreignType = 'access.widget.created.v1';
    const handled: string[] = [];
    const remember = eventHandler(widgetPayload, async (event) => {
      handled.push(event.type);
      await Promise.resolve();
    });
    const handling = consumer({ name, handlers: { [TYPE]: remember, [foreignType]: remember } });
    await handling.ready;
    const genuine = envelope();
    const publisher = await connectBroker({ url: env.rabbitmq.url('access') });
    stoppers.push(() => publisher.close());
    const foreign = envelope({ id: genuine.id, type: foreignType });
    await publisher.publish(EVENTS_EXCHANGE, foreignType, Buffer.from(JSON.stringify(foreign)), {
      messageId: foreign.id,
      userId: 'access',
    });
    await eventually(() => Promise.resolve(handled.length === 1), 'the foreign event first');

    await publishRaw(Buffer.from(JSON.stringify(genuine)), genuine.id);
    await eventually(() => Promise.resolve(handled.length === 2), 'the genuine event too');
    expect(handled).toEqual([foreignType, TYPE]);
  });

  it('dead-letters an event of a type that has no handler any more', async () => {
    const name = 'removed';
    const queue = `${SERVICE}.${name}`;
    const removedType = `${SERVICE}.widget.removed.v1`;
    const before = consumer({
      name,
      handlers: { [TYPE]: recordingHandler(queue), [removedType]: recordingHandler(queue) },
    });
    await before.ready;
    await before.stop();
    // The queue keeps its binding; the new version of the consumer dropped the handler.
    const event = envelope({ type: removedType });
    await publishRaw(Buffer.from(JSON.stringify(event)), event.id, { type: removedType });
    const after = consumer({ name, handlers: { [TYPE]: recordingHandler(queue) } });
    await after.ready;

    const dead = await nextMessage(env.adminChannel, `${queue}.dlq`);
    expect(dead.properties.messageId).toBe(event.id);
    expect(dead.properties.headers?.[DEAD_LETTER_REASON_HEADER]).toBe('no-handler');
    expect(await handledRows(queue)).toEqual([]);
  });
});
