import { SpanStatusCode } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { HEALTH_PATH_PREFIX as HTTP_HEALTH_PATH_PREFIX } from '@workspace/http';
import { afterEach, describe, expect, it } from 'vitest';
import { redactingSpanProcessor } from '../src/span-redaction.ts';
import { HEALTH_PATH_PREFIX } from '../src/telemetry.ts';

// A real SDK span through the same processor order as in production: redaction, then export.

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({
  spanProcessors: [redactingSpanProcessor, new SimpleSpanProcessor({ exporter })],
});
const tracer = provider.getTracer('span-redaction-test');

afterEach(() => {
  exporter.reset();
});

function exportedSpan() {
  const [span] = exporter.getFinishedSpans();
  if (span === undefined) throw new Error('no span exported');
  return span;
}

describe('redactingSpanProcessor', () => {
  it('replaces the raw path with the route template and removes query, addresses and user agent', () => {
    const span = tracer.startSpan('GET /invitations/:token');
    span.setAttributes({
      'http.route': '/invitations/:token',
      'url.path': '/invitations/inv-S3cr3t-fictional',
      'url.full': 'https://app.example.test/invitations/inv-S3cr3t-fictional?code=S3cr3t',
      'url.query': 'code=S3cr3t',
      'client.address': '192.0.2.10',
      'network.peer.address': '192.0.2.10',
      'user_agent.original': 'FictionalBrowser/1.0',
      'http.request.header.cookie': ['sid=fictional-session'],
      'http.response.status_code': 200,
    });
    span.end();

    expect(exportedSpan().attributes).toEqual({
      'http.route': '/invitations/:token',
      'url.path': '/invitations/:token',
      'url.full': 'https://app.example.test/invitations/:token',
      'url.query': '[REDACTED]',
      'client.address': '[REDACTED]',
      'network.peer.address': '[REDACTED]',
      'user_agent.original': '[REDACTED]',
      'http.request.header.cookie': '[REDACTED]',
      'http.response.status_code': 200,
    });
  });

  it('handles the older semantic convention names the same way', () => {
    const span = tracer.startSpan('GET');
    span.setAttributes({
      'http.route': '/reset/:code',
      'http.target': '/reset/fictional-code?x=1',
      'http.url': 'https://app.example.test/reset/fictional-code?x=1',
      'http.client_ip': '192.0.2.10',
      'net.peer.ip': '192.0.2.10',
      'net.sock.peer.addr': '192.0.2.10',
      'http.user_agent': 'FictionalBrowser/1.0',
    });
    span.end();
    expect(exportedSpan().attributes).toEqual({
      'http.route': '/reset/:code',
      'http.target': '/reset/:code',
      'http.url': 'https://app.example.test/reset/:code',
      'http.client_ip': '[REDACTED]',
      'net.peer.ip': '[REDACTED]',
      'net.sock.peer.addr': '[REDACTED]',
      'http.user_agent': '[REDACTED]',
    });
  });

  it('redacts the whole path when the request matched no route', () => {
    const span = tracer.startSpan('GET');
    span.setAttributes({
      'url.path': '/reset/fictional-code',
      'url.full': 'http://localhost:3000/reset/fictional-code',
    });
    span.end();
    expect(exportedSpan().attributes).toMatchObject({
      'url.path': '[REDACTED]',
      'url.full': 'http://localhost:3000/[REDACTED]',
    });
  });

  it('redacts the span name, attribute strings, event attributes and the status message', () => {
    const span = tracer.startSpan('notify alice@example.test');
    span.setAttribute('app.note', 'sent to alice@example.test');
    span.addEvent('exception', {
      'exception.message': 'lookup failed for alice@example.test',
    });
    span.setStatus({ code: SpanStatusCode.ERROR, message: 'alice@example.test' });
    span.end();

    const exported = exportedSpan();
    expect(exported.name).toBe('notify [REDACTED]');
    expect(exported.attributes['app.note']).toBe('sent to [REDACTED]');
    expect(exported.events[0]?.attributes).toEqual({
      'exception.message': 'lookup failed for [REDACTED]',
    });
    expect(exported.status).toEqual({ code: SpanStatusCode.ERROR, message: '[REDACTED]' });
  });

  it('keeps only the origin of a URL in the span name, as a fetch span of the web app has it', () => {
    const name =
      'fetch DELETE http://127.0.0.1:15401/v1/tenants/0b9f6c1e-4d0a-4f7e-9c41-2f0d1c7a5e10/roles/7d3c2b1a-9e8f-4a6b-8c5d-1e2f3a4b5c6d?state=fictional-state';
    const span = tracer.startSpan(name);
    span.setAttribute('next.span_name', name);
    span.end();

    const exported = exportedSpan();
    expect(exported.name).toBe('fetch DELETE http://127.0.0.1:15401/[REDACTED]');
    expect(exported.attributes['next.span_name']).toBe(exported.name);
  });

  it('drops the query string from a span name made of a method and a path', () => {
    const span = tracer.startSpan('GET /auth/callback?code=fictional-code&state=fictional-state');
    span.end();

    expect(exportedSpan().name).toBe('GET /auth/callback');
  });
});

describe('HEALTH_PATH_PREFIX', () => {
  it('is the same probe prefix as in @workspace/http, so probes are served and not traced alike', () => {
    expect(HEALTH_PATH_PREFIX).toBe(HTTP_HEALTH_PATH_PREFIX);
  });
});
