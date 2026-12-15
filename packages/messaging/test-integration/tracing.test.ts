import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from '@opentelemetry/sdk-trace';
import { withTenantTransaction } from '@workspace/db';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventHandler, startConsumer } from '../src/consumer.ts';
import { enqueueEvent } from '../src/outbox.ts';
import { startOutboxRelay } from '../src/relay.ts';
import {
  capturingLogger,
  eventually,
  SERVICE,
  silentLogger,
  startEnvironment,
  type TestEnvironment,
} from './support/environment.ts';

// tenantId and correlationId reach the consumer's logs and trace, and one trace runs from the
// request that wrote the event through the relay's publish to the consumer's processing. The SDK
// is registered here, as @workspace/telemetry does in a service; its own file keeps the global
// registration out of the other tests.

const TYPE = `${SERVICE}.widget.created.v1`;
const FAILING_TYPE = `${SERVICE}.widget.archived.v1`;
const TENANT = '3c9a1f2e-6b4d-4e8a-9f7c-1d2e3f4a5b03';
const CORRELATION_ID = 'req-trace-0001';

const exporter = new InMemorySpanExporter();
let env: TestEnvironment;

beforeAll(async () => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(
    new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
  );
  env = await startEnvironment();
});

afterAll(async () => {
  await env.stop();
  trace.disable();
  propagation.disable();
  context.disable();
});

function spanNamed(name: string): ReadableSpan {
  const span = exporter.getFinishedSpans().find((candidate) => candidate.name === name);
  if (span === undefined) throw new Error(`No span ${name}`);
  return span;
}

describe('correlation of events', () => {
  it('puts tenantId and correlationId in the consumer logs and continues the request trace', async () => {
    const logs = capturingLogger();
    const consumer = startConsumer({
      pool: env.pool,
      broker: { url: env.rabbitmq.url(SERVICE) },
      logger: logs.logger,
      service: SERVICE,
      name: 'traced',
      handlers: {
        [TYPE]: eventHandler(z.object({ widgetId: z.uuid() }), async (_event, handler) => {
          handler.logger.info('handler ran');
          await Promise.resolve();
        }),
      },
    });
    const relay = startOutboxRelay({
      pool: env.pool,
      service: SERVICE,
      broker: { url: env.rabbitmq.url(SERVICE) },
      logger: silentLogger,
      pollIntervalMs: 50,
    });
    try {
      await consumer.ready;
      const tracer = trace.getTracer('tracing-test');
      const request = tracer.startSpan('POST /widgets', { kind: SpanKind.SERVER });
      const event = await context.with(trace.setSpan(context.active(), request), () =>
        withTenantTransaction(env.pool, TENANT, (client) =>
          enqueueEvent(client, {
            type: TYPE,
            tenantId: TENANT,
            correlationId: CORRELATION_ID,
            payload: { widgetId: '7f3e2d1c-0b9a-4c8d-8e7f-6a5b4c3d2e04' },
          }),
        ),
      );
      request.end();

      // 'event processed' is logged after the commit, the last line of the event.
      await eventually(
        () => Promise.resolve(logs.withMessage('event processed').length > 0),
        'event processed',
      );
      const [handlerLine] = logs.withMessage('handler ran');
      const [processedLine] = logs.withMessage('event processed');
      for (const record of [handlerLine, processedLine]) {
        expect(record).toMatchObject({
          tenantId: TENANT,
          correlationId: CORRELATION_ID,
          messageId: event.id,
          eventType: TYPE,
          consumer: `${SERVICE}.traced`,
        });
      }

      await eventually(
        () =>
          Promise.resolve(
            exporter.getFinishedSpans().some((span) => span.name === `process ${TYPE}`),
          ),
        'process span ended',
      );
      const publish = spanNamed(`publish ${TYPE}`);
      const processing = spanNamed(`process ${TYPE}`);
      const requestContext = request.spanContext();
      // One trace: request -> publish -> process.
      expect(publish.spanContext().traceId).toBe(requestContext.traceId);
      expect(publish.parentSpanContext?.spanId).toBe(requestContext.spanId);
      expect(processing.spanContext().traceId).toBe(requestContext.traceId);
      expect(processing.parentSpanContext?.spanId).toBe(publish.spanContext().spanId);
      expect(processing.kind).toBe(SpanKind.CONSUMER);
      expect(processing.attributes).toMatchObject({
        'app.tenant_id': TENANT,
        'messaging.message.conversation_id': CORRELATION_ID,
        'messaging.message.id': event.id,
      });
    } finally {
      await relay.stop();
      await consumer.stop();
    }
  });

  it('keeps tenantId and correlationId in the logs and span of a failing event', async () => {
    const logs = capturingLogger();
    const consumer = startConsumer({
      pool: env.pool,
      broker: { url: env.rabbitmq.url(SERVICE) },
      logger: logs.logger,
      service: SERVICE,
      name: 'traced-failure',
      maxAttempts: 2,
      retryDelayMs: 100,
      handlers: {
        [FAILING_TYPE]: eventHandler(z.object({ widgetId: z.uuid() }), async () => {
          await Promise.resolve();
          throw new Error('handler fails');
        }),
      },
    });
    const relay = startOutboxRelay({
      pool: env.pool,
      service: SERVICE,
      broker: { url: env.rabbitmq.url(SERVICE) },
      logger: silentLogger,
      pollIntervalMs: 50,
    });
    try {
      await consumer.ready;
      const event = await withTenantTransaction(env.pool, TENANT, (client) =>
        enqueueEvent(client, {
          type: FAILING_TYPE,
          tenantId: TENANT,
          correlationId: 'req-trace-0002',
          payload: { widgetId: '7f3e2d1c-0b9a-4c8d-8e7f-6a5b4c3d2e05' },
        }),
      );
      await eventually(
        () => Promise.resolve(logs.withMessage('event failed; attempts exhausted').length > 0),
        'event failed; attempts exhausted',
      );
      const expected = {
        tenantId: TENANT,
        correlationId: 'req-trace-0002',
        messageId: event.id,
        eventType: FAILING_TYPE,
      };
      expect(logs.withMessage('event failed; will retry')).toEqual([
        expect.objectContaining({ ...expected, attempt: 1 }),
      ]);
      expect(logs.withMessage('event failed; attempts exhausted')).toEqual([
        expect.objectContaining({ ...expected, attempt: 2 }),
      ]);

      await eventually(
        () =>
          Promise.resolve(
            exporter.getFinishedSpans().filter((span) => span.name === `process ${FAILING_TYPE}`)
              .length === 2,
          ),
        'both attempts traced',
      );
      const attempts = exporter
        .getFinishedSpans()
        .filter((span) => span.name === `process ${FAILING_TYPE}`);
      for (const span of attempts) {
        expect(span.status.code).toBe(SpanStatusCode.ERROR);
        expect(span.attributes).toMatchObject({
          'app.tenant_id': TENANT,
          'messaging.message.conversation_id': 'req-trace-0002',
          'messaging.message.id': event.id,
        });
      }
    } finally {
      await relay.stop();
      await consumer.stop();
    }
  });
});
