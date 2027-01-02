import { setTimeout as sleep } from 'node:timers/promises';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { withSettingsTransaction } from '@workspace/db';
import type { Logger } from '@workspace/logger';
import type pg from 'pg';
import { z } from 'zod';
import { connectBroker, type BrokerConnection, type BrokerOptions } from './broker.ts';
import { EVENT_TYPE, MAX_MESSAGE_BYTES, type EventEnvelope } from './envelope.ts';
import { assertBrokerUser, EVENTS_EXCHANGE, SERVICE_NAME } from './topology.ts';
import { captureTraceContext, restoreTraceContext, tracer } from './tracing.ts';

// The outbox relay (docs/adr/0012): publishes committed outbox rows to the `events` exchange, waits
// for the broker's confirms, and deletes them. At least once: a row published but not yet deleted
// (crash, lost connection) is published again, and consumers deduplicate on the event id.
//
// The outbox's row-level security lets the relay read, park and delete rows of every tenant only in
// a transaction that sets app.outbox_relay (docs/adr/0012). Several relays may run: SKIP LOCKED gives
// each its own rows. Order is by occurrence time, but not guaranteed across a failed batch or
// several relays; consumers must not rely on order.
//
// A batch is published at once and its confirms are awaited together, so the transaction stays open
// for at most about one confirm timeout, far below the app role's idle-in-transaction timeout.
// Rows that can never be published (malformed, or a type of another service or a message too large,
// which the broker would refuse) are parked: kept with parked_at set, logged as errors, and skipped from then on, so one bad
// row cannot block the outbox.

/** The transaction setting that opens the outbox to the relay (see the messaging migration). */
export const OUTBOX_RELAY_SETTING = 'app.outbox_relay';

/** The longest confirm timeout of the relay; see startOutboxRelay. */
export const MAX_CONFIRM_TIMEOUT_MS = 30_000;

export interface OutboxRelayOptions {
  /** The service's app-role pool. */
  readonly pool: pg.Pool;
  /** The publishing service: its broker user, and the first segment of every type it publishes. */
  readonly service: string;
  readonly broker: BrokerOptions;
  readonly logger: Logger;
  /** Pause between polls when the outbox is empty. */
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  /** Pause after a failure (broker or database down), doubled up to 30 seconds. */
  readonly retryDelayMs?: number;
}

export interface OutboxRelay {
  /** Publishes one batch now; resolves with the number of events published. For tests and tools. */
  publishPending(): Promise<number>;
  /** Stops polling, waits for the current batch and closes the connection. */
  stop(): Promise<void>;
}

const rowKeySchema = z.object({ tenant_id: z.string(), id: z.string() });

const outboxRowSchema = rowKeySchema.extend({
  type: z.string().regex(EVENT_TYPE),
  payload: z.unknown(),
  correlation_id: z.string(),
  trace_context: z.record(z.string(), z.string()),
  occurred_at: z.date(),
});

type OutboxRow = z.infer<typeof outboxRowSchema>;
type RowKey = z.infer<typeof rowKeySchema>;

/** A row with the message it is published as. */
interface Publishable {
  readonly row: OutboxRow;
  readonly envelope: EventEnvelope;
  readonly body: Buffer;
}

function envelopeOf(row: OutboxRow): EventEnvelope {
  return {
    id: row.id,
    type: row.type,
    tenantId: row.tenant_id,
    correlationId: row.correlation_id,
    occurredAt: row.occurred_at.toISOString(),
    payload: row.payload,
  };
}

async function publishRow(
  connection: BrokerConnection,
  service: string,
  { row, envelope, body }: Publishable,
): Promise<void> {
  const parent = restoreTraceContext(row.trace_context);
  const span = tracer().startSpan(
    `publish ${envelope.type}`,
    {
      kind: SpanKind.PRODUCER,
      attributes: {
        'messaging.system': 'rabbitmq',
        'messaging.operation.type': 'send',
        'messaging.destination.name': EVENTS_EXCHANGE,
        'messaging.rabbitmq.destination.routing_key': envelope.type,
        'messaging.message.id': envelope.id,
        'messaging.message.conversation_id': envelope.correlationId,
        'app.tenant_id': envelope.tenantId,
      },
    },
    parent,
  );
  try {
    await connection.publish(EVENTS_EXCHANGE, envelope.type, body, {
      persistent: true,
      contentType: 'application/json',
      messageId: envelope.id,
      type: envelope.type,
      // Validated by the broker against the connection's user: consumers trust the publisher only
      // through it (docs/adr/0012).
      userId: service,
      timestamp: Math.floor(row.occurred_at.getTime() / 1000),
      headers: captureTraceContext(trace.setSpan(parent, span)),
    });
  } catch (error) {
    span.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span.end();
  }
}

function keysParameters(keys: readonly RowKey[]): [string[], string[]] {
  return [keys.map((key) => key.tenant_id), keys.map((key) => key.id)];
}

export function startOutboxRelay(options: OutboxRelayOptions): OutboxRelay {
  const { pool, logger, service } = options;
  if (!SERVICE_NAME.test(service)) throw new Error(`Invalid service name: ${service}`);
  assertBrokerUser(options.broker.url, service);
  // The batch's transaction waits for the confirms: keep it far below the app role's 60-second
  // idle-in-transaction timeout, which would end the session with the rows still locked.
  const confirmTimeoutMs = options.broker.confirmTimeoutMs;
  if (
    confirmTimeoutMs !== undefined &&
    !(
      Number.isFinite(confirmTimeoutMs) &&
      confirmTimeoutMs > 0 &&
      confirmTimeoutMs <= MAX_CONFIRM_TIMEOUT_MS
    )
  ) {
    throw new Error(
      `The relay's confirmTimeoutMs must be above 0 and at most ${String(MAX_CONFIRM_TIMEOUT_MS)}.`,
    );
  }
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const batchSize = options.batchSize ?? 100;
  const retryDelayMs = options.retryDelayMs ?? 1000;
  const log = logger.child({ component: 'outbox-relay' });
  const abort = new AbortController();
  let connection: BrokerConnection | undefined;
  let connecting: Promise<BrokerConnection> | undefined;
  let running: Promise<number> | undefined;

  async function brokerConnection(): Promise<BrokerConnection> {
    if (connection !== undefined) return connection;
    connecting ??= connectBroker(options.broker).finally(() => {
      connecting = undefined;
    });
    const opened = await connecting;
    connection = opened;
    void opened.closed.then(() => {
      if (connection === opened) connection = undefined;
    });
    return opened;
  }

  /** The reason a row can never be published, or undefined for a publishable row. */
  function unpublishable(raw: unknown): { key: RowKey; reason: string } | Publishable {
    const key = rowKeySchema.parse(raw);
    const parsed = outboxRowSchema.safeParse(raw);
    if (!parsed.success) return { key, reason: 'malformed row' };
    if (!parsed.data.type.startsWith(`${service}.`)) {
      return { key, reason: `type of another service (${parsed.data.type})` };
    }
    const envelope = envelopeOf(parsed.data);
    const body = Buffer.from(JSON.stringify(envelope));
    if (body.length > MAX_MESSAGE_BYTES) {
      return { key, reason: `message too large (${String(body.length)} bytes)` };
    }
    return { row: parsed.data, envelope, body };
  }

  async function publishBatch(): Promise<number> {
    const broker = await brokerConnection();
    const outcome = await withSettingsTransaction(
      pool,
      { [OUTBOX_RELAY_SETTING]: 'on' },
      async (client) => {
        const { rows } = await client.query(
          `SELECT tenant_id, id, type, payload, correlation_id, trace_context, occurred_at
             FROM outbox WHERE parked_at IS NULL
            ORDER BY occurred_at, tenant_id, id LIMIT $1 FOR UPDATE SKIP LOCKED`,
          [batchSize],
        );
        const publishable: Publishable[] = [];
        const parked: { key: RowKey; reason: string }[] = [];
        for (const raw of rows) {
          const checked = unpublishable(raw);
          if ('row' in checked) publishable.push(checked);
          else parked.push(checked);
        }
        // All at once on the confirm channel (in order), then every confirm together.
        const results = await Promise.allSettled(
          publishable.map((message) => publishRow(broker, service, message)),
        );
        const published = publishable.filter(
          (_row, index) => results[index]?.status === 'fulfilled',
        );
        const rejection = results.find((result) => result.status === 'rejected');
        // Rows confirmed are deleted even when others failed, so they are not sent twice.
        if (published.length > 0) {
          await client.query(
            `DELETE FROM outbox WHERE (tenant_id, id) IN
               (SELECT * FROM unnest($1::uuid[], $2::uuid[]))`,
            keysParameters(published.map(({ row }) => row)),
          );
        }
        if (parked.length > 0) {
          await client.query(
            `UPDATE outbox SET parked_at = now() WHERE (tenant_id, id) IN
               (SELECT * FROM unnest($1::uuid[], $2::uuid[]))`,
            keysParameters(parked.map((entry) => entry.key)),
          );
        }
        const failure: unknown = rejection?.reason;
        return {
          published: published.length,
          parked,
          failure: rejection === undefined ? undefined : failure,
        };
      },
    );
    for (const { key, reason } of outcome.parked) {
      log.error(
        { tenantId: key.tenant_id, messageId: key.id, reason },
        'outbox row can never be published; parked',
      );
    }
    if (outcome.failure !== undefined) {
      await broker.close();
      throw outcome.failure instanceof Error
        ? outcome.failure
        : new Error('Publishing an outbox row failed.');
    }
    return outcome.published;
  }

  async function publishPending(): Promise<number> {
    // One batch at a time per relay; a second caller waits for the running one.
    while (running !== undefined) await running.catch(() => undefined);
    const batch = publishBatch();
    running = batch;
    try {
      return await batch;
    } finally {
      running = undefined;
    }
  }

  async function loop(): Promise<void> {
    let delay = retryDelayMs;
    while (!abort.signal.aborted) {
      let wait = pollIntervalMs;
      try {
        const published = await publishPending();
        delay = retryDelayMs;
        if (published > 0) {
          log.debug({ published }, 'outbox events published');
          if (published === batchSize) wait = 0;
        }
      } catch (error) {
        log.warn({ err: error }, 'outbox relay failed; retrying');
        wait = delay;
        delay = Math.min(delay * 2, 30_000);
      }
      await sleep(wait, undefined, { signal: abort.signal }).catch(() => undefined);
    }
  }

  const looping = loop();
  return {
    publishPending,
    async stop() {
      abort.abort();
      await looping;
      await connecting?.catch(() => undefined);
      await connection?.close();
    },
  };
}
