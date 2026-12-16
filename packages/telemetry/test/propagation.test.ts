import {
  context,
  defaultTextMapGetter,
  defaultTextMapSetter,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  trace,
  TraceFlags,
} from '@opentelemetry/api';
import { SamplingDecision } from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';
import { tracePropagator, traceSampler } from '../src/telemetry.ts';
import { TRUST_INCOMING_TRACE, webPropagator } from '../src/web.ts';

// Fictional trace and span ids.
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN_ID = '00f067aa0ba902b7';
const UNSAMPLED = `00-${TRACE_ID}-${SPAN_ID}-00`;

function incoming(headers: Record<string, string>, env: Record<string, string>) {
  const propagator = webPropagator(env);
  if (propagator === undefined) throw new Error('no propagator');
  return trace.getSpanContext(propagator.extract(ROOT_CONTEXT, headers, defaultTextMapGetter));
}

describe('tracePropagator', () => {
  it('propagates W3C trace context only, never baggage', () => {
    expect(tracePropagator({})?.fields()).toEqual(['traceparent', 'tracestate']);
  });

  it('leaves the choice to the SDK when OTEL_PROPAGATORS is set', () => {
    expect(tracePropagator({ OTEL_PROPAGATORS: 'tracecontext,baggage' })).toBeUndefined();
  });
});

describe('traceSampler', () => {
  it('records a request whose caller marked its trace as not sampled', () => {
    const remote = trace.setSpanContext(ROOT_CONTEXT, {
      traceId: TRACE_ID,
      spanId: SPAN_ID,
      traceFlags: TraceFlags.NONE,
      isRemote: true,
    });
    const result = traceSampler({})?.shouldSample(remote, TRACE_ID, 'GET', SpanKind.SERVER, {}, []);
    expect(result?.decision).toBe(SamplingDecision.RECORD_AND_SAMPLED);
  });

  it('leaves the choice to the SDK when OTEL_TRACES_SAMPLER is set', () => {
    expect(traceSampler({ OTEL_TRACES_SAMPLER: 'always_off' })).toBeUndefined();
  });
});

describe('webPropagator', () => {
  it('ignores a traceparent sent by the browser', () => {
    expect(incoming({ traceparent: UNSAMPLED }, {})).toBeUndefined();
    expect(incoming({ traceparent: UNSAMPLED }, { [TRUST_INCOMING_TRACE]: 'yes' })).toBeUndefined();
  });

  it('continues it only when WEB_TRUST_INCOMING_TRACE is true', () => {
    expect(incoming({ traceparent: UNSAMPLED }, { [TRUST_INCOMING_TRACE]: 'true' })?.traceId).toBe(
      TRACE_ID,
    );
  });

  it('puts the trace context, and no baggage, on calls to the services', () => {
    const propagator = webPropagator({});
    if (propagator === undefined) throw new Error('no propagator');
    const active = propagation.setBaggage(
      trace.setSpanContext(context.active(), {
        traceId: TRACE_ID,
        spanId: SPAN_ID,
        traceFlags: TraceFlags.SAMPLED,
      }),
      propagation.createBaggage({ note: { value: 'fictional' } }),
    );
    const headers: Record<string, string> = {};
    propagator.inject(active, headers, defaultTextMapSetter);
    expect(headers).toEqual({ traceparent: `00-${TRACE_ID}-${SPAN_ID}-01` });
  });

  it('leaves the choice to the SDK when OTEL_PROPAGATORS is set', () => {
    expect(webPropagator({ OTEL_PROPAGATORS: 'tracecontext' })).toBeUndefined();
  });
});
