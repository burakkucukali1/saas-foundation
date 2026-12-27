// A stand-in for Sentry's ingest endpoint for `pnpm web:e2e` (docs/adr/0027): the web app, its
// browser pages and the services report to it instead of a real project, and the end-to-end tests
// read what arrived. Only on 127.0.0.1, only for the run's lifetime.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';

export interface FakeSentry {
  /** A DSN that points at this server (http is allowed only to this machine). */
  readonly dsn: string;
  /** GET: `{ envelopes: string[] }`, everything received so far. */
  readonly receivedUrl: string;
  close(): Promise<void>;
}

/** The project id of the fake DSN: any number works, the server accepts every project. */
const PROJECT_ID = '1';
const MAX_BODY = 1024 * 1024;

export async function startFakeSentry(): Promise<FakeSentry> {
  const envelopes: string[] = [];
  const server = createServer((request, response) => {
    // What arrived is read by the test runner, not by pages: no CORS header, so no other site open
    // in a browser on this machine can read it.
    if (request.method === 'GET' && request.url === '/received') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ envelopes }));
      return;
    }
    // Browsers post envelopes cross-origin, as to sentry.io, which allows any origin.
    response.setHeader('access-control-allow-origin', '*');
    if (request.method === 'OPTIONS') {
      response.setHeader('access-control-allow-headers', 'content-type');
      response.writeHead(204).end();
      return;
    }
    if (request.method !== 'POST' || !request.url?.startsWith(`/api/${PROJECT_ID}/envelope/`)) {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    request.on('end', () => {
      if (size > MAX_BODY) {
        response.writeHead(413).end();
        return;
      }
      const raw = Buffer.concat(chunks);
      let body: Buffer;
      try {
        body =
          request.headers['content-encoding'] === 'gzip'
            ? gunzipSync(raw, { maxOutputLength: MAX_BODY })
            : raw;
      } catch {
        // A broken or oversized gzip body is refused; it must not end the test run.
        response.writeHead(400).end();
        return;
      }
      envelopes.push(body.toString('utf8'));
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${String(port)}`;
  return {
    dsn: `http://e2e@127.0.0.1:${String(port)}/${PROJECT_ID}`,
    receivedUrl: `${origin}/received`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
