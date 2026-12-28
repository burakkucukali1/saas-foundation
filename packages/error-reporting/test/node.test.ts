import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// The real Node SDK, in a child process, against a fake Sentry server on this machine: what actually
// leaves the process (docs/adr/0027).

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'report.ts');
const PROJECT_ID = '4500000000000000';

let server: Server;
let dsn: string;
let bodies: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks);
      bodies.push(
        (request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString('utf8'),
      );
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  dsn = `http://fictionalpublickey@127.0.0.1:${String(port)}/${PROJECT_ID}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  bodies = [];
});

interface Run {
  readonly code: number | null;
  readonly stdout: string;
}

function run(mode: string, env: Record<string, string>): Promise<Run> {
  // The child gets only the SENTRY_* values given here, never the developer's own.
  const rest = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('SENTRY_')),
  );
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [FIXTURE, mode], {
      env: { ...rest, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      // A hung child is ended before the test's 30 s, so its output still shows.
      timeout: 20_000,
    });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout });
    });
  });
}

/** The error events among the envelopes received (an envelope is JSON lines: header, item, …). */
function events(): Record<string, unknown>[] {
  return bodies.flatMap((body) => {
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

const LEAKS = [
  'fictional-password',
  'fictional-session-id',
  'fictional-db-password',
  'fictional.bearer.token',
  'alice@example.test',
  '192.0.2.1',
];

// Each test starts a Node process that loads the SDK: about 0.4 s alone, but over Vitest's 5 s
// default while `pnpm verify` lints, typechecks and tests every package at once (Stage 28).
describe('error reporting with the Node SDK', { timeout: 30_000 }, () => {
  it('sends nothing and starts nothing without SENTRY_DSN', async () => {
    const result = await run('capture', {});
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('started=false');
    expect(bodies).toEqual([]);
  });

  it('sends a reported error with only the tenant id, the request id and the service', async () => {
    const result = await run('capture', {
      SENTRY_DSN: dsn,
      SENTRY_ENVIRONMENT: 'test',
      SENTRY_RELEASE: 'fixture@1.0.0',
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('started=true');
    expect(events()).toHaveLength(1);
    const [event, ...others] = events();
    expect(others).toEqual([]);
    expect(event).toMatchObject({
      environment: 'test',
      release: 'fixture@1.0.0',
      tags: {
        service: 'fixture-service',
        tenant_id: '0b9c1c5e-7d1a-4c3e-9f3a-2f4b5c6d7e8f',
        request_id: 'req-123',
      },
    });
    expect(Object.keys(event?.['tags'] ?? {}).sort()).toEqual([
      'request_id',
      'service',
      'tenant_id',
    ]);
    for (const field of ['user', 'extra', 'contexts', 'breadcrumbs', 'request', 'server_name']) {
      expect(event, field).not.toHaveProperty(field);
    }
    // The error and its cause, both redacted.
    const values = (event?.['exception'] as { values: { value: string }[] }).values;
    expect(values.map((value) => value.value)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('[REDACTED]'),
        'postgres://app:[REDACTED]@db/tenancy refused',
      ]),
    );
    const everything = bodies.join('\n');
    for (const leaked of LEAKS) expect(everything, leaked).not.toContain(leaked);
  });

  it('reports an unhandled rejection, and the process still ends with an error', async () => {
    const result = await run('rejection', { SENTRY_DSN: dsn });
    expect(result.code).not.toBe(0);
    expect(events()).toHaveLength(1);
    const [event] = events();
    const values = (event?.['exception'] as { values: { mechanism?: { handled?: boolean } }[] })
      .values;
    expect(values.some((value) => value.mechanism?.handled === false)).toBe(true);
    for (const leaked of LEAKS) expect(bodies.join('\n'), leaked).not.toContain(leaked);
  });

  it('reports an uncaught exception, and the process still ends with an error', async () => {
    const result = await run('uncaught', { SENTRY_DSN: dsn });
    expect(result.code).not.toBe(0);
    expect(events()).toHaveLength(1);
    const [event] = events();
    const values = (event?.['exception'] as { values: { mechanism?: { handled?: boolean } }[] })
      .values;
    expect(values.some((value) => value.mechanism?.handled === false)).toBe(true);
    for (const leaked of LEAKS) expect(bodies.join('\n'), leaked).not.toContain(leaked);
  });

  it('still ends the process on an AbortError rejection, which the SDK itself skips', async () => {
    const result = await run('abort', { SENTRY_DSN: dsn });
    expect(result.code).not.toBe(0);
    expect(events()).toHaveLength(1);
  });

  it('reports an unhandled rejection and keeps running when asked to, as the web server does', async () => {
    const result = await run('keep', { SENTRY_DSN: dsn });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('still running');
    expect(events()).toHaveLength(1);
    for (const leaked of LEAKS) expect(bodies.join('\n'), leaked).not.toContain(leaked);
  });

  it('ends with an error on an unhandled rejection without SENTRY_DSN too, as before', async () => {
    const result = await run('rejection', {});
    expect(result.code).not.toBe(0);
    expect(bodies).toEqual([]);
  });
});
