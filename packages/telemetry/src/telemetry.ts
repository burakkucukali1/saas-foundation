import type { IncomingMessage } from 'node:http';
import { OTLPTraceExporter as OtlpJsonTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as OtlpProtobufTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor, type SpanProcessor } from '@opentelemetry/sdk-trace';
import { redactingSpanProcessor } from './span-redaction.ts';

/** Packages patched by the instrumentations below; the ESM loader hook intercepts only these. */
export const INSTRUMENTED_MODULES = ['http', 'https', 'express', 'pg', 'pino'] as const;

/** Health routes live under this prefix in every service (see @workspace/http). */
export const HEALTH_PATH_PREFIX = '/health/';

type Environment = Readonly<Record<string, string | undefined>>;

let sdk: NodeSDK | undefined;

/** Health probes run every few seconds; tracing them only adds noise. */
export function isHealthProbe(request: IncomingMessage): boolean {
  return request.url?.startsWith(HEALTH_PATH_PREFIX) ?? false;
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

/**
 * Starts the OpenTelemetry SDK: traces, metrics and logs over OTLP. Configured only through the
 * standard OTEL_* environment variables (OTEL_SERVICE_NAME, OTEL_EXPORTER_OTLP_ENDPOINT,
 * OTEL_SDK_DISABLED, ...). Normally started by register.ts.
 */
export function startTelemetry(): void {
  if (sdk !== undefined) return;
  sdk = new NodeSDK({
    spanProcessors: traceSpanProcessors(),
    instrumentations: [
      new HttpInstrumentation({ ignoreIncomingRequestHook: isHealthProbe }),
      new ExpressInstrumentation(),
      // Query parameter values are never recorded.
      new PgInstrumentation({ enhancedDatabaseReporting: false }),
      // Adds trace_id and span_id to log lines and sends logs over OTLP (to Loki locally). The
      // exported records are the logger's already redacted lines.
      new PinoInstrumentation(),
    ],
  });
  sdk.start();
}

/** Flushes and stops telemetry. Call it during graceful shutdown. */
export async function shutdownTelemetry(): Promise<void> {
  const running = sdk;
  sdk = undefined;
  await running?.shutdown();
}
