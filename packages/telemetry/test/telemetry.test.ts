import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// A fake OTLP/HTTP (JSON) receiver; the fixture app is started in a child process with the preload,
// exactly as a service would be. This checks the real ESM patching of http, express and pino.

interface KeyValue {
  key: string;
  value: { stringValue?: string; intValue?: string | number };
}
interface Span {
  traceId: string;
  name: string;
  kind: number;
  attributes?: KeyValue[];
}
interface LogRecord {
  traceId?: string;
  body?: { stringValue?: string };
}
interface Resource {
  attributes: KeyValue[];
}
interface Export {
  resourceSpans?: { resource: Resource; scopeSpans: { spans: Span[] }[] }[];
  resourceLogs?: { resource: Resource; scopeLogs: { logRecords: LogRecord[] }[] }[];
  resourceMetrics?: { resource: Resource; scopeMetrics: { metrics: { name: string }[] }[] }[];
}

import { redactingSpanProcessor } from '../src/span-redaction.ts';
import { resourceDetectors, traceSpanProcessors } from '../src/telemetry.ts';
import { FIXTURE_SECRETS, INCOMING_TRACE_ID } from './fixtures/secrets.ts';

const REGISTER = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'register.ts')).href;
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'instrumented-app.ts');
const SERVICE_NAME = 'telemetry-fixture';

const received: Export[] = [];
let receiver: Server;
let stdout = '';

function attribute(attributes: KeyValue[] | undefined, key: string): string | undefined {
  const value = attributes?.find((entry) => entry.key === key)?.value;
  return value?.stringValue ?? (value?.intValue === undefined ? undefined : String(value.intValue));
}

function spans(): Span[] {
  return received.flatMap((item) =>
    (item.resourceSpans ?? []).flatMap((resource) => {
      expect(attribute(resource.resource.attributes, 'service.name')).toBe(SERVICE_NAME);
      return resource.scopeSpans.flatMap((scope) => scope.spans);
    }),
  );
}

function logLines(): { msg?: string; trace_id?: string; healthStatus?: number }[] {
  return stdout
    .trim()
    .split('\n')
    .map((text) => JSON.parse(text) as { msg?: string; trace_id?: string; healthStatus?: number });
}

function logRecords(): LogRecord[] {
  return received.flatMap((item) =>
    (item.resourceLogs ?? []).flatMap((resource) =>
      resource.scopeLogs.flatMap((scope) => scope.logRecords),
    ),
  );
}

function serverSpan(): Span {
  const span = spans().find(
    (item) => item.kind === 2 && attribute(item.attributes, 'http.route') === '/hello',
  );
  if (span === undefined) throw new Error('no HTTP server span received');
  return span;
}

beforeAll(async () => {
  receiver = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (body += chunk));
    request.on('end', () => {
      received.push(JSON.parse(body) as Export);
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const { port } = receiver.address() as AddressInfo;

  const result = await promisify(execFile)(process.execPath, ['--import', REGISTER, FIXTURE], {
    env: {
      PATH: process.env['PATH'] ?? '',
      OTEL_SERVICE_NAME: SERVICE_NAME,
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(port)}`,
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
    },
    timeout: 30_000,
  });
  stdout = result.stdout;
}, 40_000);

afterAll(async () => {
  await new Promise((resolve) => receiver.close(resolve));
});

describe('telemetry preload', () => {
  it('exports an HTTP server span for a request, under the configured service name', () => {
    expect(attribute(serverSpan().attributes, 'http.route')).toBe('/hello');
  });

  it('exports Express route spans in the same trace', () => {
    const traceId = serverSpan().traceId;
    const handler = spans().find((span) => span.name.startsWith('request handler'));
    expect(handler?.traceId).toBe(traceId);
  });

  it('describes the service instance, but not the host, the process owner or the command line', () => {
    const resources = received.flatMap((item) => [
      ...(item.resourceSpans ?? []).map((resource) => resource.resource),
      ...(item.resourceLogs ?? []).map((resource) => resource.resource),
      ...(item.resourceMetrics ?? []).map((resource) => resource.resource),
    ]);
    expect(resources.length).toBeGreaterThan(0);
    for (const resource of resources) {
      const keys = resource.attributes.map((entry) => entry.key);
      expect(keys).toContain('service.instance.id');
      const personal = keys.filter((key) => /^(host|process|os)\./.test(key));
      expect(personal).toEqual([]);
    }
  });

  it('does not trace health probes', () => {
    expect(serverSpan()).toBeDefined();
    const health = spans().filter((span) =>
      JSON.stringify(span.attributes ?? []).includes('/health/'),
    );
    expect(health).toEqual([]);
  });

  it('continues the trace of an incoming W3C traceparent header', () => {
    expect(serverSpan().traceId).toBe(INCOMING_TRACE_ID);
  });

  it('adds the trace id to log lines and sends the log record in the same trace', () => {
    const traceId = serverSpan().traceId;
    const line = logLines().find((entry) => entry.msg?.startsWith('hello handled'));
    expect(line?.trace_id).toBe(traceId);

    const record = logRecords().find((item) => item.body?.stringValue?.startsWith('hello handled'));
    expect(record?.traceId).toBe(traceId);
  });

  it('really served the health probe that must not be traced', () => {
    expect(logLines().find((entry) => entry.msg === 'health checked')?.healthStatus).toBe(200);
  });

  it('redacts logs under the preload, on stdout and in exported log records', () => {
    const exportedLogs = JSON.stringify(logRecords());
    for (const secret of Object.values(FIXTURE_SECRETS)) {
      expect(stdout).not.toContain(secret);
      expect(exportedLogs).not.toContain(secret);
    }
    expect(stdout).toContain('hello handled with Bearer [REDACTED]');
  });

  it('exports no secret, email or client address in spans', () => {
    const exportedSpans = JSON.stringify(spans());
    for (const secret of Object.values(FIXTURE_SECRETS)) {
      expect(exportedSpans).not.toContain(secret);
    }
    expect(attribute(serverSpan().attributes, 'url.query')).toBe('[REDACTED]');
    expect(attribute(serverSpan().attributes, 'client.address')).toBe('[REDACTED]');
  });

  it('records the failing request, with the email removed from the error details', () => {
    const failed = spans().find(
      (span) => attribute(span.attributes, 'http.response.status_code') === '500',
    );
    expect(failed).toBeDefined();
    expect(JSON.stringify(received)).not.toContain(FIXTURE_SECRETS.email);
    // Not satisfied by absence alone: the error details were recorded, in redacted form.
    expect(JSON.stringify(spans())).toContain('lookup failed for [REDACTED]');
  });

  it('exports the HTTP server duration metric under its stable name', () => {
    const names = received.flatMap((item) =>
      (item.resourceMetrics ?? []).flatMap((resource) =>
        resource.scopeMetrics.flatMap((scope) => scope.metrics.map((metric) => metric.name)),
      ),
    );
    // The stable name, in seconds: the dashboard and the alert rules query its Prometheus form,
    // http_server_request_duration_seconds.
    expect(names).toContain('http.server.request.duration');
  });
});

describe('resourceDetectors', () => {
  it('leaves the choice to the SDK when OTEL_NODE_RESOURCE_DETECTORS is set', () => {
    expect(resourceDetectors({ OTEL_NODE_RESOURCE_DETECTORS: 'all' })).toBeUndefined();
    expect(resourceDetectors({})).toHaveLength(3);
  });
});

describe('traceSpanProcessors', () => {
  it('puts redaction before export', () => {
    const processors = traceSpanProcessors({});
    expect(processors).toHaveLength(2);
    expect(processors[0]).toBe(redactingSpanProcessor);
  });

  it('exports nothing with OTEL_TRACES_EXPORTER=none', () => {
    expect(traceSpanProcessors({ OTEL_TRACES_EXPORTER: 'none' })).toEqual([]);
  });

  it.each([
    [{ OTEL_TRACES_EXPORTER: 'zipkin' }, 'Unsupported OTEL_TRACES_EXPORTER'],
    [{ OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }, 'Unsupported OTLP protocol'],
  ])('refuses configuration it cannot honour: %j', (env, message) => {
    expect(() => traceSpanProcessors(env)).toThrow(message);
  });
});
