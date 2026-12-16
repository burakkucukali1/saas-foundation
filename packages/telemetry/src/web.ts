// Telemetry for a Next.js server, started from its instrumentation file (docs/adr/0017). Next.js
// makes the spans of requests, rendering and fetch calls itself; this adds the trace pipeline
// (redaction, then OTLP) and the undici instrumentation, which puts `traceparent` on the server's
// outgoing fetch calls, so the services continue the request's trace. No module hooks: Next.js
// bundles its server code, so the services' instrumentations (http, express, pg, pino) are not used.
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { resourceDetectors, traceSpanProcessors } from './pipeline.ts';

let sdk: NodeSDK | undefined;

/**
 * Starts the OpenTelemetry SDK for traces of the web app, configured like the services through the
 * standard OTEL_* environment variables (OTEL_SERVICE_NAME, OTEL_EXPORTER_OTLP_ENDPOINT,
 * OTEL_SDK_DISABLED, ...).
 */
export function startWebTelemetry(): void {
  if (sdk !== undefined) return;
  const detectors = resourceDetectors();
  sdk = new NodeSDK({
    ...(detectors === undefined ? {} : { resourceDetectors: detectors }),
    spanProcessors: traceSpanProcessors(),
    instrumentations: [new UndiciInstrumentation()],
  });
  sdk.start();
}
