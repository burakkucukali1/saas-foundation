// The trace pipeline shared by services (telemetry.ts) and the web app (web.ts). It loads no
// instrumentation, so the web app's entry point does not pull in the server instrumentations.
import { OTLPTraceExporter as OtlpJsonTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as OtlpProtobufTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import type { Context, TextMapGetter, TextMapPropagator, TextMapSetter } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  resourceAttributesEnvDetector,
  serviceNameEnvDetector,
  serviceInstanceIdDetector,
  type ResourceDetector,
} from '@opentelemetry/resources';
import {
  AlwaysOnSampler,
  BatchSpanProcessor,
  ParentBasedSampler,
  type Sampler,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import { redactingSpanProcessor } from './span-redaction.ts';

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * What every span, metric and log record says about its origin: the service (OTEL_SERVICE_NAME and
 * OTEL_RESOURCE_ATTRIBUTES) and its instance. The SDK's default also adds the host (its name is a
 * person's machine name on a developer's machine), the process (its owner and full command line)
 * and the operating system; none of them helps to find a request, so they are left out. A
 * deployment that wants them sets them in OTEL_RESOURCE_ATTRIBUTES. Setting
 * OTEL_NODE_RESOURCE_DETECTORS hands the choice back to the SDK (undefined here).
 */
export function resourceDetectors(env: Environment = process.env): ResourceDetector[] | undefined {
  if ((env['OTEL_NODE_RESOURCE_DETECTORS'] ?? '') !== '') return undefined;
  return [serviceInstanceIdDetector, resourceAttributesEnvDetector, serviceNameEnvDetector];
}

/**
 * W3C trace context only. The SDK's default also propagates W3C baggage, which would carry any
 * value a caller puts there into every downstream service. Setting OTEL_PROPAGATORS hands the
 * choice back to the SDK (undefined here).
 */
export function tracePropagator(env: Environment = process.env): TextMapPropagator | undefined {
  if ((env['OTEL_PROPAGATORS'] ?? '') !== '') return undefined;
  return new W3CTraceContextPropagator();
}

/**
 * Every trace is recorded, whatever the caller's sampled flag says: a caller cannot switch tracing
 * off for its requests. Setting OTEL_TRACES_SAMPLER hands the choice back to the SDK (undefined
 * here).
 */
export function traceSampler(env: Environment = process.env): Sampler | undefined {
  if ((env['OTEL_TRACES_SAMPLER'] ?? '') !== '') return undefined;
  return new ParentBasedSampler({
    root: new AlwaysOnSampler(),
    remoteParentNotSampled: new AlwaysOnSampler(),
  });
}

/**
 * The propagator at the edge, where requests come from the internet: it injects the trace context
 * into outgoing calls but ignores an incoming one, so a browser cannot join, steer or mark traces,
 * unless `trustIncoming` is set (the web app's end-to-end tests set it to send a known trace).
 */
export function edgePropagator(
  inner: TextMapPropagator,
  trustIncoming: boolean,
): TextMapPropagator {
  return {
    inject: (context: Context, carrier: unknown, setter: TextMapSetter): void => {
      inner.inject(context, carrier, setter);
    },
    extract: (context: Context, carrier: unknown, getter: TextMapGetter): Context =>
      trustIncoming ? inner.extract(context, carrier, getter) : context,
    fields: (): string[] => inner.fields(),
  };
}

/**
 * The trace pipeline: redaction first, then OTLP export. It replaces the SDK's own pipeline from
 * environment variables (which would have no redaction), honouring the same variables:
 * OTEL_TRACES_EXPORTER (`otlp` or `none`) and OTEL_EXPORTER_OTLP[_TRACES]_PROTOCOL
 * (`http/protobuf`, the default, or `http/json`). The exporter reads the endpoint, header and timeout
 * variables itself. Batching uses the SDK defaults; the OTEL_BSP_* variables are not applied.
 */
export function traceSpanProcessors(env: Environment = process.env): SpanProcessor[] {
  const exporters = (env['OTEL_TRACES_EXPORTER'] ?? 'otlp')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (exporters.length === 0 || exporters.includes('none')) return [];
  const unsupported = exporters.filter((name) => name !== 'otlp');
  if (unsupported.length > 0) {
    throw new Error(
      `Unsupported OTEL_TRACES_EXPORTER: ${unsupported.join(', ')} (use otlp or none)`,
    );
  }
  const protocol =
    env['OTEL_EXPORTER_OTLP_TRACES_PROTOCOL'] ??
    env['OTEL_EXPORTER_OTLP_PROTOCOL'] ??
    'http/protobuf';
  if (protocol !== 'http/protobuf' && protocol !== 'http/json') {
    throw new Error(
      `Unsupported OTLP protocol for traces: ${protocol} (use http/protobuf or http/json)`,
    );
  }
  const exporter =
    protocol === 'http/json' ? new OtlpJsonTraceExporter() : new OtlpProtobufTraceExporter();
  return [redactingSpanProcessor, new BatchSpanProcessor({ exporter })];
}
