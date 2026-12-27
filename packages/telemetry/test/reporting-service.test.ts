import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// A service's failures reach Sentry through the real telemetry preload (docs/adr/0027): the fixture
// is started like a service, `node --import @workspace/telemetry/register`, with SENTRY_DSN set to a
// fake Sentry on this machine, which also receives the service's traces (OTLP/HTTP JSON).

const REGISTER = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'register.ts')).href;
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'reporting-service.ts');
const SERVICE = 'reporting-fixture';
const TENANT = '5e7a9c1b-3d5f-4b7d-9f1a-3c5e7a9c1b30';
const REQUEST_ID = 'req-fictional-service';
const LEAKS = ['fictional-session-id', 'fictional.bearer.token', 'fictional-password'];

let server: Server;
const envelopes: string[] = [];
const traceExports: string[] = [];
let stdout = '';

function events(): Record<string, unknown>[] {
  return envelopes.flatMap((body) => {
    const lines = body.split('\n').filter((line) => line.trim() !== '');
    const found: Record<string, unknown>[] = [];
    for (let index = 1; index < lines.length - 1; index += 2) {
      const header = JSON.parse(lines[index] ?? '{}') as { type?: string };
      if (header.type === 'event') {
        found.push(JSON.parse(lines[index + 1] ?? '{}') as Record<string, unknown>);
      }
    }
    return found;
  });
}

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks);
      const body = (
        request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw
      ).toString('utf8');
      if (request.url?.includes('/envelope/') === true) envelopes.push(body);
      else if (request.url === '/v1/traces') traceExports.push(body);
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const result = await promisify(execFile)(process.execPath, ['--import', REGISTER, FIXTURE], {
    env: {
      PATH: process.env['PATH'] ?? '',
      OTEL_SERVICE_NAME: SERVICE,
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(port)}`,
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_LOGS_EXPORTER: 'none',
      SENTRY_DSN: `http://fictionalpublickey@127.0.0.1:${String(port)}/4500000000000000`,
      SENTRY_ENVIRONMENT: 'test',
    },
    timeout: 30_000,
  });
  stdout = result.stdout;
}, 40_000);

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('a service started with the telemetry preload and SENTRY_DSN', () => {
  it('reports a failed request with the service, the tenant id and the request id only', () => {
    expect(stdout).toContain('status=500');
    expect(events()).toHaveLength(1);
    const [event] = events();
    expect(event?.['tags']).toEqual({
      service: SERVICE,
      tenant_id: TENANT,
      request_id: REQUEST_ID,
    });
    for (const field of ['user', 'extra', 'contexts', 'breadcrumbs', 'request']) {
      expect(event, field).not.toHaveProperty(field);
    }
  });

  it("sends none of the request's cookie, bearer token or body", () => {
    expect(envelopes.length).toBeGreaterThan(0);
    const everything = envelopes.join('\n');
    for (const leaked of LEAKS) expect(everything, leaked).not.toContain(leaked);
  });

  it('still exports the traces of the service', () => {
    expect(traceExports.join('\n')).toContain(SERVICE);
    expect(traceExports.join('\n')).toContain('/v1/tenants/:tenantId/failing');
  });
});
