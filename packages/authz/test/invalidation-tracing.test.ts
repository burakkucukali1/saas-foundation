import { propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import type { ConsumeMessage, MessageProperties } from 'amqplib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { processAccessEvent, type AccessClient } from '../src/index.ts';

// The SDK is registered globally here, as @workspace/telemetry does in a service; its own file keeps
// the registration out of the other tests.

const TENANT = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b01';
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const PARENT_SPAN_ID = '00f067aa0ba902b7';
const exporter = new InMemorySpanExporter();

beforeAll(() => {
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(
    new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
  );
});

afterAll(() => {
  trace.disable();
  propagation.disable();
});

beforeEach(() => {
  exporter.reset();
});

const client: AccessClient = {
  isAllowed: () => Promise.resolve(false),
  forgetSubject: () => undefined,
  forgetTenant: () => undefined,
  forgetAll: () => undefined,
  size: 0,
};

function properties(
  userId: string,
  headers: Record<string, unknown> | undefined,
): MessageProperties {
  return {
    contentType: undefined,
    contentEncoding: undefined,
    headers,
    deliveryMode: undefined,
    priority: undefined,
    correlationId: undefined,
    replyTo: undefined,
    expiration: undefined,
    messageId: undefined,
    timestamp: undefined,
    type: undefined,
    userId,
    appId: undefined,
    clusterId: undefined,
  };
}

function roleChanged(
  headers: Record<string, unknown> | undefined,
  userId = 'access',
): Pick<ConsumeMessage, 'content' | 'properties'> {
  return {
    content: Buffer.from(
      JSON.stringify({
        id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c04',
        type: 'access.role.changed.v1',
        tenantId: TENANT,
        correlationId: 'req-1',
        occurredAt: '2026-12-16T10:00:00.000Z',
        payload: { roleId: '6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d' },
      }),
    ),
    properties: properties(userId, headers),
  };
}

describe('processAccessEvent', () => {
  it("continues the publisher's trace in a consumer span that says what the event meant", () => {
    const outcome = processAccessEvent(
      client,
      roleChanged({ traceparent: `00-${TRACE_ID}-${PARENT_SPAN_ID}-01` }),
      'sample.decision-cache.q1',
    );
    expect(outcome).toBe('forgot-tenant');
    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('process access event');
    expect(span?.kind).toBe(SpanKind.CONSUMER);
    expect(span?.spanContext().traceId).toBe(TRACE_ID);
    expect(span?.parentSpanContext?.spanId).toBe(PARENT_SPAN_ID);
    expect(span?.attributes['decision_cache.outcome']).toBe('forgot-tenant');
    expect(span?.attributes['messaging.destination.name']).toBe('sample.decision-cache.q1');
    expect(span?.attributes['tenant.id']).toBe(TENANT);
  });

  it('records an event from anyone but the access service as ignored, with no tenant', () => {
    expect(processAccessEvent(client, roleChanged(undefined, 'sample'), 'q')).toBe('ignored');
    const [span] = exporter.getFinishedSpans();
    expect(span?.attributes['decision_cache.outcome']).toBe('ignored');
    expect(span?.attributes['tenant.id']).toBeUndefined();
  });

  it('ends the span as failed when forgetting the decisions throws', () => {
    const failing: AccessClient = {
      ...client,
      forgetTenant: () => {
        throw new Error('fictional failure');
      },
    };
    expect(() => processAccessEvent(failing, roleChanged(undefined), 'q')).toThrow(
      'fictional failure',
    );
    const [span] = exporter.getFinishedSpans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
  });

  it('starts a new trace for a message without trace headers, or with malformed ones', () => {
    processAccessEvent(client, roleChanged(undefined), 'q');
    processAccessEvent(client, roleChanged({ traceparent: 42 }), 'q');
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(2);
    for (const span of spans) {
      expect(span.parentSpanContext).toBeUndefined();
      expect(span.spanContext().traceId).not.toBe(TRACE_ID);
    }
  });
});
