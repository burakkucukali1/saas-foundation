// The trace pipeline shared by services (telemetry.ts) and the web app (web.ts). It loads no
// instrumentation, so the web app's entry point does not pull in the server instrumentations.
import { OTLPTraceExporter as OtlpJsonTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as OtlpProtobufTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import {
  resourceAttributesEnvDetector,
  hostDetector,
  serviceNameEnvDetector,
  serviceInstanceIdDetector,
  type ResourceDetector,
} from '@opentelemetry/resources';
import { BatchSpanProcessor, type SpanProcessor } from '@opentelemetry/sdk-trace';
import { redactingSpanProcessor } from './span-redaction.ts';

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * What every span, metric and log record says about its origin: the service (OTEL_SERVICE_NAME and
 * OTEL_RESOURCE_ATTRIBUTES), its instance and its host. The SDK's default also adds the process
 * (its owner, which is a person's user name on a developer's machine, and its full command line)
 * and the operating system; neither helps to find a request, so they are left out. Setting
 * OTEL_NODE_RESOURCE_DETECTORS hands the choice back to the SDK (undefined here).
 */
export function resourceDetectors(env: Environment = process.env): ResourceDetector[] | undefined {
  if ((env['OTEL_NODE_RESOURCE_DETECTORS'] ?? '') !== '') return undefined;
  return [
    serviceInstanceIdDetector,
    hostDetector,
    resourceAttributesEnvDetector,
    serviceNameEnvDetector,
  ];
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
