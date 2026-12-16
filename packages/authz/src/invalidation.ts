import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { ACCESS_EVENTS, assignmentsChangedPayload, roleChangedPayload } from '@workspace/contracts';
import { TENANT_SPAN_ATTRIBUTE } from '@workspace/http';
import type { Logger } from '@workspace/logger';
import {
  assertBrokerUser,
  connectBroker,
  EVENTS_EXCHANGE,
  parseEnvelope,
  restoreTraceContext,
  traceHeaders,
  type BrokerConnection,
  type BrokerOptions,
} from '@workspace/messaging';
import type { ConsumeMessage } from 'amqplib';
import type { AccessClient } from './access-client.ts';

// Forgets cached decisions when the access service says they changed (docs/adr/0013). Every running
// instance must hear every event, so each gets its own exclusive queue, deleted with its connection;
// a shared durable queue would hand each event to one instance only. Messages are not acknowledged
// one by one and not retried: a lost event costs at most the cache's time to live, and after every
// (re)connection the whole cache is forgotten, since events may have passed while it was away.

/** The service that publishes access events: its broker user, validated by the broker. */
export const ACCESS_PUBLISHER = 'access';

export interface DecisionCacheInvalidationOptions {
  readonly client: AccessClient;
  /** This service: its broker user, and the prefix of its queue. */
  readonly service: string;
  readonly broker: BrokerOptions;
  readonly logger: Logger;
  /** Pause before reconnecting, doubled up to 30 seconds. */
  readonly reconnectDelayMs?: number;
}

export interface DecisionCacheInvalidation {
  /** Resolves once the first queue is bound and consumed. */
  readonly ready: Promise<void>;
  stop(): Promise<void>;
}

type AccessEventOutcome = 'forgot-subject' | 'forgot-tenant' | 'ignored';

/** The outcome, and the tenant of an event that was applied. */
function handleAccessEvent(
  client: AccessClient,
  message: Pick<ConsumeMessage, 'content' | 'properties'>,
): { readonly outcome: AccessEventOutcome; readonly tenantId?: string } {
  const ignored = { outcome: 'ignored' } as const;
  // Only the access service may say that decisions changed; user_id is checked by the broker.
  if (message.properties.userId !== ACCESS_PUBLISHER) return ignored;
  let event;
  try {
    event = parseEnvelope(message.content);
  } catch {
    return ignored;
  }
  if (event.type === ACCESS_EVENTS.assignmentsChanged) {
    const payload = assignmentsChangedPayload.safeParse(event.payload);
    if (!payload.success) return ignored;
    client.forgetSubject(event.tenantId, payload.data.subject);
    return { outcome: 'forgot-subject', tenantId: event.tenantId };
  }
  if (event.type === ACCESS_EVENTS.roleChanged) {
    if (!roleChangedPayload.safeParse(event.payload).success) return ignored;
    client.forgetTenant(event.tenantId);
    return { outcome: 'forgot-tenant', tenantId: event.tenantId };
  }
  return ignored;
}

/** What one access event means for the cache; ignored events change nothing. */
export function applyAccessEvent(
  client: AccessClient,
  message: Pick<ConsumeMessage, 'content' | 'properties'>,
): AccessEventOutcome {
  return handleAccessEvent(client, message).outcome;
}

/**
 * applyAccessEvent in a consumer span that continues the publisher's trace, so a request that
 * changed decisions shows, in one trace, every service that forgot them (docs/adr/0017). The span's
 * name is fixed: the message's type is the publisher's word, and the outcome says what it meant.
 * An applied event's tenant goes on the span as `tenant.id`, as on the services' request spans.
 */
export function processAccessEvent(
  client: AccessClient,
  message: Pick<ConsumeMessage, 'content' | 'properties'>,
  queue: string,
): AccessEventOutcome {
  const headers: unknown = message.properties.headers;
  const span = trace.getTracer('@workspace/authz').startSpan(
    'process access event',
    {
      kind: SpanKind.CONSUMER,
      attributes: {
        'messaging.system': 'rabbitmq',
        'messaging.operation.type': 'process',
        'messaging.destination.name': queue,
      },
    },
    restoreTraceContext(
      traceHeaders(
        typeof headers === 'object' && headers !== null
          ? (headers as Readonly<Record<string, unknown>>)
          : undefined,
      ),
    ),
  );
  try {
    const { outcome, tenantId } = handleAccessEvent(client, message);
    span.setAttribute('decision_cache.outcome', outcome);
    if (tenantId !== undefined) span.setAttribute(TENANT_SPAN_ATTRIBUTE, tenantId);
    return outcome;
  } catch (error) {
    span.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span.end();
  }
}

export function startDecisionCacheInvalidation(
  options: DecisionCacheInvalidationOptions,
): DecisionCacheInvalidation {
  const { client, service } = options;
  assertBrokerUser(options.broker.url, service);
  const log = options.logger.child({ component: 'decision-cache-invalidation' });
  const baseDelay = options.reconnectDelayMs ?? 1000;
  const abort = new AbortController();
  let connection: BrokerConnection | undefined;
  let markReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });

  async function listenUntilClosed(): Promise<void> {
    const broker = await connectBroker(options.broker);
    connection = broker;
    try {
      const { channel } = broker;
      // Exclusive: deleted when this connection closes; named under the service's own prefix, the
      // only queue names its broker user may declare.
      const queue = `${service}.decision-cache.${randomUUID()}`;
      await channel.assertQueue(queue, { exclusive: true, durable: false, autoDelete: true });
      for (const type of Object.values(ACCESS_EVENTS)) {
        await channel.bindQueue(queue, EVENTS_EXCHANGE, type);
      }
      await channel.consume(
        queue,
        (message) => {
          if (message === null) return;
          if (processAccessEvent(client, message, queue) === 'ignored') {
            log.info({ type: message.properties.type as unknown }, 'access event ignored');
          }
        },
        { noAck: true },
      );
      // Events may have passed while no queue existed.
      client.forgetAll();
      markReady();
      log.info({ queue }, 'listening for access events');
      await broker.closed;
    } finally {
      connection = undefined;
      await broker.close().catch(() => undefined);
    }
  }

  // A function, so that the check is not narrowed away across the awaits.
  const stopping = (): boolean => abort.signal.aborted;

  async function loop(): Promise<void> {
    let delay = baseDelay;
    while (!stopping()) {
      try {
        await listenUntilClosed();
        delay = baseDelay;
        if (!stopping()) log.warn('broker connection closed; reconnecting');
      } catch (error) {
        if (stopping()) break;
        log.warn({ err: error }, 'cannot listen for access events; retrying');
      }
      // Whatever happened while away: decisions may be stale.
      client.forgetAll();
      await sleep(delay, undefined, { signal: abort.signal }).catch(() => undefined);
      delay = Math.min(delay * 2, 30_000);
    }
  }

  const looping = loop();
  return {
    ready,
    async stop() {
      abort.abort();
      await connection?.close().catch(() => undefined);
      await looping;
    },
  };
}
