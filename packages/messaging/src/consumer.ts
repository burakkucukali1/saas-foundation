import { setTimeout as sleep } from 'node:timers/promises';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { withTenantTransaction } from '@workspace/db';
import type { Logger } from '@workspace/logger';
import type { ConsumeMessage, Options } from 'amqplib';
import type pg from 'pg';
import type { z } from 'zod';
import { connectBroker, type BrokerConnection, type BrokerOptions } from './broker.ts';
import {
  EventEnvelopeError,
  MAX_PAYLOAD_BYTES,
  parseEnvelope,
  type ReceivedEvent,
} from './envelope.ts';
import {
  assertBrokerUser,
  consumerTopology,
  declareConsumerTopology,
  type ConsumerTopology,
} from './topology.ts';
import { restoreTraceContext, traceHeaders, tracer } from './tracing.ts';

// Idempotent consumers (docs/adr/0012). Each delivery is handled in one tenant transaction that
// first records the event id in the inbox: a duplicate finds its id there and is acknowledged
// without running the handler again, and a failure rolls back the inbox row with the handler's work.
// The message is acknowledged only after that transaction committed, or after it was handed to the
// retry or dead-letter queue with a broker confirm, so a crash at any point leads to a redelivery,
// never to a lost event.
//
// Who published an event is known only from the message's user_id, which the broker validates
// against the publishing connection's user. The first segment of the event type must name that user:
// otherwise a service could slip another service's facts past the topic permissions (through an
// exchange binding, an alternate exchange or dead-lettering), and the consumer would act on them
// under the event's tenant. Such messages go to the dead-letter queue (docs/adr/0012).
//
// Dead-lettering keeps the user_id, so another service could hold a genuine event in a queue of
// its own and dead-letter it back into `events` much later, to any routing key. The broker records
// every dead-lettering in the x-death header, which publishers cannot change on a message they did
// not publish: a message that any queue of another service dead-lettered is refused too.

/**
 * Header with the delivery attempt (1 for the first). Set by this consumer on its retries, and
 * trusted only on messages its own service published (the retry queue), never from a publisher.
 */
export const ATTEMPT_HEADER = 'x-attempt';
/** The original publisher of a message this consumer re-published (retry or dead-letter queue). */
export const PUBLISHER_HEADER = 'x-publisher';
export const DEAD_LETTER_REASON_HEADER = 'x-dead-letter-reason';
export const ERROR_NAME_HEADER = 'x-error-name';
/** Size of a dead-lettered message that was too large to keep; its body is left empty. */
export const ORIGINAL_BYTES_HEADER = 'x-original-bytes';

export type DeadLetterReason =
  | 'too-large'
  | 'foreign-dead-letter'
  | 'invalid-envelope'
  | 'untrusted-publisher'
  | 'no-handler'
  | 'permanent-error'
  | 'attempts-exhausted';

/** Largest message accepted: the payload limit plus room for the envelope. */
export const MAX_MESSAGE_BYTES = MAX_PAYLOAD_BYTES + 8 * 1024;

/**
 * Thrown by a handler (or for a payload that does not match its schema) when retrying cannot help:
 * the message goes to the dead-letter queue at once.
 */
export class PermanentEventError extends Error {
  /** Tells it apart from a plain Error by shape too, not only by prototype. */
  readonly permanent = true;

  constructor(message: string) {
    super(message);
    this.name = 'PermanentEventError';
  }
}

export interface HandlerContext {
  /** The tenant transaction of this event; the inbox row is part of it. Use it for all writes. */
  readonly client: pg.PoolClient;
  /** Carries tenantId, correlationId, messageId and eventType. */
  readonly logger: Logger;
}

export interface EventHandler {
  process(event: ReceivedEvent<unknown>, context: HandlerContext): Promise<void>;
}

/** A handler whose payload is parsed with `payload` first; a mismatch is a PermanentEventError. */
export function eventHandler<S extends z.ZodType>(
  payload: S,
  handle: (event: ReceivedEvent<z.output<S>>, context: HandlerContext) => Promise<void>,
): EventHandler {
  return {
    async process(event, handlerContext) {
      const result = payload.safeParse(event.payload);
      if (!result.success) {
        throw new PermanentEventError(`The payload of ${event.type} does not match its schema.`);
      }
      await handle({ ...event, payload: result.data }, handlerContext);
    },
  };
}

export interface ConsumerOptions {
  /** The service's app-role pool. */
  readonly pool: pg.Pool;
  readonly broker: BrokerOptions;
  readonly logger: Logger;
  /** The service name: queues `<service>.<consumer>…`, the only ones its broker user may use. */
  readonly service: string;
  /** Consumer name within the service; with the service, it names the queues and the inbox entries. */
  readonly name: string;
  /** Handlers by event type (`tenancy.tenant.provisioned.v1`). */
  readonly handlers: Readonly<Record<string, EventHandler>>;
  /** Attempts before a failing event goes to the dead-letter queue (default 5). */
  readonly maxAttempts?: number;
  /** Wait between attempts (default 5 seconds); fixed per queue once declared. */
  readonly retryDelayMs?: number;
  /**
   * Events handled at the same time (default 4). Each holds a pool connection while it runs: keep it
   * well below the pool's size, or give consumers their own pool.
   */
  readonly prefetch?: number;
  /** Wait before reconnecting after the broker went away, doubled up to 30 seconds (default 1 s). */
  readonly reconnectDelayMs?: number;
}

export interface Consumer {
  readonly topology: ConsumerTopology;
  /** Resolves once the consumer has declared its topology and consumes (first connection). */
  readonly ready: Promise<void>;
  /** Stops consuming, waits for events in progress and closes the connection. */
  stop(): Promise<void>;
}

function stringProperty(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

interface Delivery {
  /** The broker user that published the event, as far as it can be trusted. */
  readonly publisher: string | undefined;
  readonly attempt: number;
}

type Outcome =
  | { readonly kind: 'done' }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'retry'; readonly error: Error }
  | { readonly kind: 'dead-letter'; readonly reason: DeadLetterReason; readonly error?: Error };

export function startConsumer(options: ConsumerOptions): Consumer {
  const { pool, logger, handlers, service, name } = options;
  const maxAttempts = options.maxAttempts ?? 5;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error('maxAttempts must be a positive integer.');
  }
  const topology = consumerTopology({
    service,
    consumer: name,
    eventTypes: Object.keys(handlers),
    retryDelayMs: options.retryDelayMs ?? 5000,
  });
  assertBrokerUser(options.broker.url, service);
  const consumerName = topology.queue;
  const log = logger.child({ consumer: consumerName });
  const abort = new AbortController();
  /** A function, so that checks after an await are not narrowed away by the compiler. */
  const stopping = (): boolean => abort.signal.aborted;
  const inFlight = new Set<Promise<void>>();
  let connection: BrokerConnection | undefined;
  let markReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });

  /**
   * Only this service may publish to its own exchange, so a message under its own user_id is one of
   * its retries: there, and only there, the attempt and original publisher headers are trusted.
   */
  function deliveryOf(message: ConsumeMessage): Delivery {
    const userId = stringProperty(message.properties.userId);
    if (userId !== service) return { publisher: userId, attempt: 1 };
    const headers = message.properties.headers;
    const attempt: unknown = headers?.[ATTEMPT_HEADER];
    return {
      publisher: stringProperty(headers?.[PUBLISHER_HEADER]) ?? service,
      attempt:
        typeof attempt === 'number' && Number.isInteger(attempt) && attempt >= 1 ? attempt : 1,
    };
  }

  /** The queue of another service that dead-lettered the message, if any (x-death, set by the broker). */
  function foreignDeadLetterQueue(message: ConsumeMessage): string | undefined {
    const deaths: unknown = message.properties.headers?.['x-death'];
    if (deaths === undefined) return undefined;
    if (!Array.isArray(deaths)) return '(unreadable x-death)';
    for (const death of deaths as unknown[]) {
      const queue: unknown =
        typeof death === 'object' && death !== null
          ? (death as { queue?: unknown }).queue
          : undefined;
      const name =
        typeof queue === 'string' ? queue : Buffer.isBuffer(queue) ? queue.toString() : '';
      if (!name.startsWith(`${service}.`)) return name === '' ? '(unreadable x-death)' : name;
    }
    return undefined;
  }

  async function decide(message: ConsumeMessage, delivery: Delivery): Promise<Outcome> {
    const { attempt } = delivery;
    if (message.content.length > MAX_MESSAGE_BYTES) {
      log.error({ bytes: message.content.length }, 'message too large');
      return { kind: 'dead-letter', reason: 'too-large' };
    }
    const foreignQueue = foreignDeadLetterQueue(message);
    if (foreignQueue !== undefined) {
      log.error(
        { messageId: message.properties.messageId as unknown, queue: foreignQueue },
        'message was dead-lettered by a queue of another service',
      );
      return { kind: 'dead-letter', reason: 'foreign-dead-letter' };
    }
    let event;
    try {
      event = parseEnvelope(message.content);
    } catch (error) {
      if (error instanceof EventEnvelopeError) {
        log.error({ messageId: message.properties.messageId as unknown }, error.message);
        return { kind: 'dead-letter', reason: 'invalid-envelope', error };
      }
      throw error;
    }
    const eventLogger = log.child({
      tenantId: event.tenantId,
      correlationId: event.correlationId,
      messageId: event.id,
      eventType: event.type,
      attempt,
    });
    if (event.type.split('.')[0] !== delivery.publisher) {
      eventLogger.error(
        { publisher: delivery.publisher ?? null },
        'event type does not belong to its publisher',
      );
      return { kind: 'dead-letter', reason: 'untrusted-publisher' };
    }
    const handler = handlers[event.type];
    if (handler === undefined) {
      eventLogger.error('no handler for this event type');
      return { kind: 'dead-letter', reason: 'no-handler' };
    }
    const span = tracer().startSpan(
      `process ${event.type}`,
      {
        kind: SpanKind.CONSUMER,
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.operation.type': 'process',
          'messaging.destination.name': topology.queue,
          'messaging.consumer.group.name': consumerName,
          'messaging.message.id': event.id,
          'messaging.message.conversation_id': event.correlationId,
          'app.tenant_id': event.tenantId,
          'app.attempt': attempt,
        },
      },
      restoreTraceContext(traceHeaders(message.properties.headers)),
    );
    try {
      return await context.with(
        trace.setSpan(context.active(), span),
        async (): Promise<Outcome> => {
          try {
            const outcome = await withTenantTransaction(pool, event.tenantId, async (client) => {
              const { rowCount } = await client.query(
                `INSERT INTO inbox (tenant_id, consumer, message_id) VALUES ($1, $2, $3)
                 ON CONFLICT DO NOTHING`,
                [event.tenantId, consumerName, event.id],
              );
              if (rowCount === 0) return { kind: 'duplicate' } as const;
              await handler.process(event, { client, logger: eventLogger });
              return { kind: 'done' } as const;
            });
            if (outcome.kind === 'duplicate') eventLogger.info('duplicate event skipped');
            else eventLogger.info('event processed');
            return outcome;
          } catch (caught) {
            const error = caught instanceof Error ? caught : new Error(String(caught));
            span.setStatus({ code: SpanStatusCode.ERROR });
            span.setAttribute('error.type', error.name);
            if (error instanceof PermanentEventError) {
              eventLogger.error({ err: error }, 'event failed permanently');
              return { kind: 'dead-letter', reason: 'permanent-error', error };
            }
            if (attempt >= maxAttempts) {
              eventLogger.error({ err: error }, 'event failed; attempts exhausted');
              return { kind: 'dead-letter', reason: 'attempts-exhausted', error };
            }
            eventLogger.warn({ err: error }, 'event failed; will retry');
            return { kind: 'retry', error };
          }
        },
      );
    } finally {
      span.end();
    }
  }

  /** Re-publishes the message unchanged except for our headers; the original is acked after the confirm. */
  function forward(
    broker: BrokerConnection,
    message: ConsumeMessage,
    routingKey: string,
    delivery: Delivery,
    headers: Readonly<Record<string, unknown>>,
    content: Buffer = message.content,
  ): Promise<void> {
    const { properties } = message;
    const kept = {
      contentType: stringProperty(properties.contentType),
      messageId: stringProperty(properties.messageId),
      type: stringProperty(properties.type),
    };
    const publishOptions: Options.Publish = {
      persistent: true,
      ...Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== undefined)),
      // Re-published under this service's own user; the original publisher travels in a header.
      userId: service,
      headers: {
        ...traceHeaders(properties.headers),
        // A message without a publisher keeps an empty one, which matches no event type: replayed
        // from the dead-letter queue, it is not mistaken for one of this service's own.
        [PUBLISHER_HEADER]: delivery.publisher ?? '',
        ...headers,
      },
    };
    return broker.publish(topology.directExchange, routingKey, content, publishOptions);
  }

  async function handle(broker: BrokerConnection, message: ConsumeMessage): Promise<void> {
    const delivery = deliveryOf(message);
    const { attempt } = delivery;
    const outcome = await decide(message, delivery);
    switch (outcome.kind) {
      case 'done':
      case 'duplicate':
        break;
      case 'retry':
        await forward(broker, message, topology.retryQueue, delivery, {
          [ATTEMPT_HEADER]: attempt + 1,
        });
        break;
      case 'dead-letter': {
        // A message over the limit is not copied: a flood of them would fill the broker's disk.
        const tooLarge = message.content.length > MAX_MESSAGE_BYTES;
        await forward(
          broker,
          message,
          topology.deadLetterQueue,
          delivery,
          {
            [ATTEMPT_HEADER]: attempt,
            [DEAD_LETTER_REASON_HEADER]: outcome.reason,
            // The error's class only: messages can contain personal data.
            ...(outcome.error === undefined ? {} : { [ERROR_NAME_HEADER]: outcome.error.name }),
            ...(tooLarge ? { [ORIGINAL_BYTES_HEADER]: message.content.length } : {}),
          },
          tooLarge ? Buffer.alloc(0) : message.content,
        );
        break;
      }
    }
    broker.channel.ack(message);
  }

  async function consumeUntilClosed(): Promise<void> {
    const broker = await connectBroker(options.broker);
    connection = broker;
    try {
      await declareConsumerTopology(broker.channel, topology);
      await broker.channel.prefetch(options.prefetch ?? 4);
      await broker.channel.consume(topology.queue, (message) => {
        if (message === null) return; // cancelled by the broker (queue deleted); `closed` follows
        const work = handle(broker, message).catch((error: unknown) => {
          // Not acked: the broker redelivers it once the channel closes.
          log.warn({ err: error }, 'could not settle a message; closing the channel');
          void broker.close();
        });
        inFlight.add(work);
        void work.finally(() => inFlight.delete(work));
      });
      markReady();
      log.info({ queue: topology.queue }, 'consuming');
      await Promise.race([
        broker.closed,
        new Promise<void>((resolve) => {
          abort.signal.addEventListener(
            'abort',
            () => {
              resolve();
            },
            { once: true },
          );
        }),
      ]);
    } finally {
      if (abort.signal.aborted) {
        await Promise.allSettled(inFlight);
        await broker.close();
      }
      connection = undefined;
    }
  }

  async function run(): Promise<void> {
    const initialDelay = options.reconnectDelayMs ?? 1000;
    let delay = initialDelay;
    while (!abort.signal.aborted) {
      const started = Date.now();
      try {
        await consumeUntilClosed();
        if (stopping()) return;
        log.warn('broker connection closed; reconnecting');
      } catch (error) {
        log.warn({ err: error }, 'cannot consume; retrying');
      }
      // A connection that held for a while starts the backoff anew.
      if (Date.now() - started > 30_000) delay = initialDelay;
      await sleep(delay, undefined, { signal: abort.signal }).catch(() => undefined);
      delay = Math.min(delay * 2, 30_000);
    }
  }

  const running = run();
  return {
    topology,
    ready,
    async stop() {
      abort.abort();
      await running;
      await connection?.close();
    },
  };
}
