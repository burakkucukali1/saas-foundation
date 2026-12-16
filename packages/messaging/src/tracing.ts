import {
  context,
  propagation,
  ROOT_CONTEXT,
  trace,
  type Context,
  type Tracer,
} from '@opentelemetry/api';

// Trace context travels with an event: captured when the event is written to the outbox, continued
// by the relay's publish span, and continued again by the consumer's process span, so one trace
// shows the request, the publish and every consumer (W3C Trace Context, `traceparent` and
// `tracestate`). Without a registered SDK (unit tests, OTEL_SDK_DISABLED) all of this is a no-op.

export type TraceCarrier = Record<string, string>;

const TRACE_HEADERS = ['traceparent', 'tracestate'] as const;

export function tracer(): Tracer {
  return trace.getTracer('@workspace/messaging');
}

/** The active trace context as headers. */
export function captureTraceContext(from: Context = context.active()): TraceCarrier {
  const carrier: TraceCarrier = {};
  propagation.inject(from, carrier);
  return carrier;
}

/** Only the trace headers, and only string values: headers come from the outside. */
export function traceHeaders(headers: Readonly<Record<string, unknown>> | undefined): TraceCarrier {
  const carrier: TraceCarrier = {};
  for (const name of TRACE_HEADERS) {
    const value = headers?.[name];
    if (typeof value === 'string' && value.length <= 512) carrier[name] = value;
  }
  return carrier;
}

export function restoreTraceContext(carrier: TraceCarrier): Context {
  return propagation.extract(ROOT_CONTEXT, carrier);
}
