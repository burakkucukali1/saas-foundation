import type { IncomingMessage } from 'node:http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { flushErrorReporting } from '@workspace/error-reporting/node';
import {
  resourceDetectors,
  traceSampler,
  traceSpanProcessors,
  tracePropagator,
} from './pipeline.ts';

export {
  resourceDetectors,
  traceSampler,
  traceSpanProcessors,
  tracePropagator,
} from './pipeline.ts';

/** Packages patched by the instrumentations below; the ESM loader hook intercepts only these. */
export const INSTRUMENTED_MODULES = ['http', 'https', 'express', 'pg', 'pino'] as const;

/** Health routes live under this prefix in every service (see @workspace/http). */
export const HEALTH_PATH_PREFIX = '/health/';

let sdk: NodeSDK | undefined;

/** Health probes run every few seconds; tracing them only adds noise. */
export function isHealthProbe(request: IncomingMessage): boolean {
  return request.url?.startsWith(HEALTH_PATH_PREFIX) ?? false;
}

/**
 * Starts the OpenTelemetry SDK: traces, metrics and logs over OTLP. Configured only through the
 * standard OTEL_* environment variables (OTEL_SERVICE_NAME, OTEL_EXPORTER_OTLP_ENDPOINT,
 * OTEL_SDK_DISABLED, ...). Normally started by register.ts.
 */
export function startTelemetry(): void {
  if (sdk !== undefined) return;
  const detectors = resourceDetectors();
  const propagator = tracePropagator();
  const sampler = traceSampler();
  sdk = new NodeSDK({
    ...(detectors === undefined ? {} : { resourceDetectors: detectors }),
    ...(propagator === undefined ? {} : { textMapPropagator: propagator }),
    ...(sampler === undefined ? {} : { sampler }),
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

/** Flushes and stops telemetry, and sends queued error reports. Call it during graceful shutdown. */
export async function shutdownTelemetry(): Promise<void> {
  const running = sdk;
  sdk = undefined;
  await Promise.all([running?.shutdown(), flushErrorReporting()]);
}
