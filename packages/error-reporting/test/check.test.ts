import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

// `pnpm sentry:check` (docs/adr/0029): the real CLI in a child process, against a fake Sentry
// server on this machine that accepts or refuses the event.

const CLI = path.join(import.meta.dirname, '..', 'scripts', 'check-cli.ts');
const PROJECT_ID = '4500000000000001';
const KEY = 'fictionalcheckkey';

let server: Server | undefined;

afterEach(async () => {
  const current = server;
  server = undefined;
  if (current === undefined) return;
  current.closeAllConnections();
  await new Promise((resolve) => current.close(resolve));
});

/**
 * A fake Sentry answering every request with `status`, or never with `null`; returns its DSN and
 * the bodies received.
 */
async function fakeSentry(status: number | null): Promise<{ dsn: string; bodies: string[] }> {
  const bodies: string[] = [];
  const created = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks);
      bodies.push(
        (request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString('utf8'),
      );
      if (status !== null) {
        response.writeHead(status, { 'content-type': 'application/json' }).end('{}');
      }
    });
  });
  server = created;
  await new Promise<void>((resolve) => created.listen(0, '127.0.0.1', resolve));
  const { port } = created.address() as AddressInfo;
  return { dsn: `http://${KEY}@127.0.0.1:${String(port)}/${PROJECT_ID}`, bodies };
}

function run(
  env: Record<string, string>,
  args: readonly string[] = [],
): Promise<{ code: number | null; output: string }> {
  const rest = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('SENTRY_')),
  );
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...rest, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      // A hung child is ended before the test's 30 s, so its output still shows.
      timeout: 20_000,
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, output });
    });
  });
}

/** The error event in the envelopes received (an envelope is JSON lines: header, item, …). */
function event(bodies: readonly string[]): Record<string, unknown> | undefined {
  for (const body of bodies) {
    const lines = body.split('\n').filter((line) => line.trim() !== '');
    for (let index = 1; index < lines.length - 1; index += 2) {
      const header = JSON.parse(lines[index] ?? '{}') as { type?: string };
      if (header.type === 'event') {
        return JSON.parse(lines[index + 1] ?? '{}') as Record<string, unknown>;
      }
    }
  }
  return undefined;
}

// Each test starts a Node process that loads the SDK: about 0.4 s alone, but over Vitest's 5 s
// default while `pnpm verify` lints, typechecks and tests every package at once (Stage 28).
describe('pnpm sentry:check', { timeout: 30_000 }, () => {
  it('prints only "sent" when Sentry accepts the test event, which carries the service tag only', async () => {
    const sentry = await fakeSentry(200);
    const result = await run({ SENTRY_DSN: sentry.dsn, SENTRY_ENVIRONMENT: 'local' });
    expect(result).toEqual({ code: 0, output: 'sent\n' });
    const sent = event(sentry.bodies);
    expect(sent).toMatchObject({
      environment: 'local',
      level: 'error',
      tags: { service: 'sentry-check' },
      exception: { values: [{ type: 'Error', value: 'sentry:check test event' }] },
    });
    expect(Object.keys(sent?.['tags'] ?? {})).toEqual(['service']);
    for (const field of ['request', 'user', 'breadcrumbs', 'extra', 'server_name']) {
      expect(sent, field).not.toHaveProperty(field);
    }
  });

  it('prints the status, and never the DSN, when Sentry refuses the event', async () => {
    const sentry = await fakeSentry(403);
    const result = await run({ SENTRY_DSN: sentry.dsn });
    expect(result).toEqual({ code: 1, output: 'failed: HTTP 403\n' });
    expect(result.output).not.toContain(KEY);
  });

  it('prints only "failed: timeout" when Sentry does not answer in time', async () => {
    const sentry = await fakeSentry(null);
    const result = await run({ SENTRY_DSN: sentry.dsn }, ['300']);
    expect(result).toEqual({ code: 1, output: 'failed: timeout\n' });
  });

  it('prints only "failed: not delivered" when nothing listens at the address', async () => {
    const sentry = await fakeSentry(200);
    const closed = server;
    server = undefined;
    await new Promise((resolve) => closed?.close(resolve));
    const result = await run({ SENTRY_DSN: sentry.dsn });
    expect(result).toEqual({ code: 1, output: 'failed: not delivered\n' });
  });

  it('refuses a malformed DSN with the error class only, never the DSN', async () => {
    const result = await run({ SENTRY_DSN: `ftp://${KEY}@127.0.0.1/1` });
    expect(result.code).toBe(1);
    expect(result.output).toBe('failed: Error (check the SENTRY_* settings)\n');
  });

  it('says it is off and sends nothing without SENTRY_DSN', async () => {
    const sentry = await fakeSentry(200);
    const result = await run({ SENTRY_DSN: '' });
    expect(result).toEqual({ code: 1, output: 'off: SENTRY_DSN is not set\n' });
    expect(sentry.bodies).toEqual([]);
  });
});
