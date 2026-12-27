import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The web server's failed requests reach Sentry (docs/adr/0027): the real instrumentation file and
// the real SDK, in a child process, against a fake Sentry on this machine.

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'web-server-report.ts');
const LEAKS = [
  'fictional-render-token',
  'fictional-query-token',
  'fictional-session-id',
  '/t/north',
];

let server: Server;
const envelopes: string[] = [];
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
      envelopes.push(
        (request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString('utf8'),
      );
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const result = await promisify(execFile)(process.execPath, [FIXTURE], {
    env: {
      PATH: process.env['PATH'] ?? '',
      NODE_ENV: 'test',
      NEXT_RUNTIME: 'nodejs',
      OTEL_SDK_DISABLED: 'true',
      OTEL_SERVICE_NAME: 'web',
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

describe('the web server with SENTRY_DSN', () => {
  it('reports a failed request with the service tag only, its text redacted', () => {
    const render = events().find((event) =>
      JSON.stringify(event['exception']).includes('fictional render failure'),
    );
    expect(render?.['tags']).toEqual({ service: 'web' });
    expect(JSON.stringify(render?.['exception'])).toContain('token=[REDACTED]');
    for (const field of ['user', 'extra', 'contexts', 'breadcrumbs', 'request']) {
      expect(render, field).not.toHaveProperty(field);
    }
  });

  it("sends nothing of the request's address or cookie", () => {
    expect(envelopes.length).toBeGreaterThan(0);
    const everything = envelopes.join('\n');
    for (const leaked of LEAKS) expect(everything, leaked).not.toContain(leaked);
  });

  it('reports an unhandled rejection and keeps serving, as Next.js does', () => {
    expect(stdout).toContain('still serving');
    expect(events()).toHaveLength(2);
    expect(JSON.stringify(events())).toContain('fictional late-awaited prefetch');
  });
});
