// Telemetry for a Next.js server, started from its instrumentation file (docs/adr/0017). Next.js
// makes the spans of requests, rendering and fetch calls itself; this adds the trace pipeline
// (redaction, then OTLP) and the undici instrumentation, which puts `traceparent` on the server's
// outgoing fetch calls, so the services continue the request's trace. No module hooks: Next.js
// bundles its server code, so the services' instrumentations (http, express, pg, pino) are not used.
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import type { TextMapPropagator } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { startErrorReporting } from '@workspace/error-reporting/node';
import {
  edgePropagator,
  resourceDetectors,
  traceSampler,
  traceSpanProcessors,
  tracePropagator,
} from './pipeline.ts';

type Environment = Readonly<Record<string, string | undefined>>;

/** Set to `true` to continue a `traceparent` sent by the client (only the end-to-end tests do). */
export const TRUST_INCOMING_TRACE = 'WEB_TRUST_INCOMING_TRACE';

let sdk: NodeSDK | undefined;
let stopping: (() => void) | undefined;

/**
 * The web app's propagator: W3C trace context into the services, nothing taken from the browser
 * unless WEB_TRUST_INCOMING_TRACE is `true`. OTEL_PROPAGATORS replaces it (undefined here).
 */
export function webPropagator(env: Environment = process.env): TextMapPropagator | undefined {
  const inner = tracePropagator(env);
  if (inner === undefined) return undefined;
  return edgePropagator(inner, env[TRUST_INCOMING_TRACE] === 'true');
}

/**
 * Starts the OpenTelemetry SDK for traces of the web app, configured like the services through the
 * standard OTEL_* environment variables (OTEL_SERVICE_NAME, OTEL_EXPORTER_OTLP_ENDPOINT,
 * OTEL_SDK_DISABLED, ...). Spans still in the batch are flushed when the server gets SIGTERM.
 */
export function startWebTelemetry(env: Environment = process.env): void {
  if (sdk !== undefined) return;
  const detectors = resourceDetectors(env);
  const propagator = webPropagator(env);
  const sampler = traceSampler(env);
  const running = new NodeSDK({
    ...(detectors === undefined ? {} : { resourceDetectors: detectors }),
    ...(propagator === undefined ? {} : { textMapPropagator: propagator }),
    ...(sampler === undefined ? {} : { sampler }),
    spanProcessors: traceSpanProcessors(env),
    instrumentations: [new UndiciInstrumentation()],
  });
  sdk = running;
  running.start();
  stopping = (): void => {
    void shutdownWebTelemetry();
  };
  process.once('SIGTERM', stopping);
  // Errors to Sentry, only when SENTRY_DSN is set (docs/adr/0027), as in the services' preload.
  startErrorReporting(env['OTEL_SERVICE_NAME'] ?? 'web', env);
}

/**
 * Reports a failed request of the web app's server (Next.js's onRequestError) to Sentry; does
 * nothing without SENTRY_DSN. Loaded through this package, so Node.js loads the SDK unbundled.
 */
export { reportError } from '@workspace/error-reporting/node';

/** Flushes and stops the web app's telemetry. */
export async function shutdownWebTelemetry(): Promise<void> {
  const running = sdk;
  sdk = undefined;
  if (stopping !== undefined) process.off('SIGTERM', stopping);
  stopping = undefined;
  await running?.shutdown();
}
