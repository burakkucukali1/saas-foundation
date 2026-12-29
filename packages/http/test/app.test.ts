import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLogger, type Logger } from '@workspace/logger';
import express, { type Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createHttpApp,
  getRequestContext,
  HttpProblem,
  parseBody,
  parseQuery,
  rawBody,
  registerOperations,
  type HttpAppOptions,
  type ProblemDetails,
} from '../src/index.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const logLines: Record<string, unknown>[] = [];
const logger: Logger = createLogger({
  name: 'http-test',
  level: 'debug',
  destination: {
    write: (line: string) => logLines.push(JSON.parse(line) as Record<string, unknown>),
  },
});

const createProject = z.strictObject({
  name: z.string().min(1),
  settings: z.strictObject({ color: z.string() }).optional(),
});
const looseProject = z.object({ name: z.string() });
const nestedLooseProject = z.strictObject({ settings: z.object({ color: z.string() }) });

let database: 'up' | 'down' | 'hanging' = 'up';

async function listen(
  options: Partial<HttpAppOptions> & Pick<HttpAppOptions, 'routes'>,
): Promise<{ server: Server; url: string }> {
  const app: Express = createHttpApp({ logger, ...options });
  const started = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => started.once('listening', resolve));
  return {
    server: started,
    url: `http://127.0.0.1:${String((started.address() as AddressInfo).port)}`,
  };
}

async function close(server: Server): Promise<void> {
  await new Promise((resolve) => server.close(resolve));
}

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  ({ server, url: baseUrl } = await listen({
    readinessTimeoutMs: 200,
    readinessCacheMs: 0,
    readiness: {
      database: () => {
        if (database === 'up') return Promise.resolve();
        if (database === 'down') return Promise.reject(new Error('connect ECONNREFUSED db:5432'));
        return new Promise(() => undefined);
      },
      broker: () => Promise.resolve(),
    },
    routes: (router) => {
      router.post('/projects', (request, response) => {
        const body = parseBody(createProject, request);
        response.status(201).json({ name: body.name, requestId: getRequestContext()?.requestId });
      });
      router.get('/projects', (request, response) => {
        const query = parseQuery(z.strictObject({ page: z.coerce.number().int().min(1) }), request);
        response.json({ page: query.page });
      });
      router.post('/loose', (request, response) => {
        parseBody(looseProject, request);
        response.status(204).end();
      });
      router.post('/nested-loose', (request, response) => {
        parseBody(nestedLooseProject, request);
        response.status(204).end();
      });
      router.get('/invitations/:token', async (_request, response) => {
        await new Promise((resolve) => setImmediate(resolve));
        response.json({ requestId: getRequestContext()?.requestId });
      });
      const tenantRoutes = express.Router({ mergeParams: true });
      tenantRoutes.get('/projects/:projectId', (_request, response) => {
        response.status(204).end();
      });
      router.use('/tenants/:tenantId', tenantRoutes);
      registerOperations(
        router,
        [
          {
            operationId: 'tenantNotes',
            method: 'get',
            path: '/v1/tenants/:tenantId/notes',
            summary: 'Notes of a tenant',
            params: z.strictObject({ tenantId: z.uuid() }),
            responses: { 200: { description: 'The tenant' } },
          },
        ],
        {
          tenantNotes: (_input, _request, response) => {
            getRequestContext()?.logger.info('listing notes');
            response.json({ notes: [] });
          },
        },
      );
      registerOperations(
        router,
        [
          {
            operationId: 'tenantSecrets',
            method: 'get',
            path: '/v1/tenants/:tenantId/vault',
            summary: 'Refused for everyone',
            permission: 'fictional.vault.read',
            params: z.strictObject({ tenantId: z.uuid() }),
            responses: { 200: { description: 'Never sent' } },
          },
        ],
        {
          tenantSecrets: (_input, _request, response) => {
            response.status(204).end();
          },
        },
        {
          authorize: () => () => {
            throw new HttpProblem(403, { detail: 'Not allowed.' });
          },
        },
      );
      router.get('/maintenance', () => {
        throw new HttpProblem(503, { detail: 'Down for maintenance.' });
      });
      router.get('/conflict', () => {
        throw new HttpProblem(409, { detail: 'A project with this name exists.' });
      });
      router.get('/limit', () => {
        throw new HttpProblem(409, { detail: 'The plan is full.', code: 'plan-limit' });
      });
      router.get('/broken', async () => {
        await Promise.resolve();
        throw new Error('database password fictional-secret was rejected');
      });
    },
  }));
});

afterAll(async () => {
  await close(server);
});

beforeEach(() => {
  logLines.length = 0;
  database = 'up';
});

function postJson(path: string, body: string, headers: Record<string, string> = {}) {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

/** Checks the problem+json shape and that its request id matches the response header. */
async function problem(response: Response): Promise<ProblemDetails> {
  expect(response.headers.get('content-type')).toMatch(/^application\/problem\+json/);
  const body = (await response.json()) as ProblemDetails;
  expect(response.headers.get('x-request-id')).toMatch(/.+/);
  expect(body.requestId).toBe(response.headers.get('x-request-id'));
  return body;
}

/** The access log line is written on the server's 'finish' event, which may follow the response. */
async function completedLine(): Promise<Record<string, unknown>> {
  return vi.waitFor(() => {
    const line = logLines.find((entry) => entry['msg'] === 'request completed');
    if (line === undefined) throw new Error('no access log line yet');
    return line;
  });
}

describe('request ids', () => {
  it('creates a request id when none is sent and returns it in the response header', async () => {
    const response = await fetch(`${baseUrl}/health/live`);
    expect(response.headers.get('x-request-id')).toMatch(UUID);
  });

  it('propagates a well-formed incoming request id to the response, the route and the logs', async () => {
    const response = await postJson('/projects', '{"name":"Atlas"}', {
      'x-request-id': 'corr-123.abc',
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('x-request-id')).toBe('corr-123.abc');
    expect(await response.json()).toEqual({ name: 'Atlas', requestId: 'corr-123.abc' });
    expect(await completedLine()).toMatchObject({
      requestId: 'corr-123.abc',
      method: 'POST',
      route: '/projects',
      status: 201,
    });
  });

  it('keeps the request context across await in async routes', async () => {
    const response = await fetch(`${baseUrl}/invitations/abc`, {
      headers: { 'x-request-id': 'corr-async' },
    });
    expect(await response.json()).toEqual({ requestId: 'corr-async' });
  });

  it.each(['has spaces in it', 'x'.repeat(129), 'quote"injection', 'lineébreak'])(
    'replaces the malformed incoming request id %j with a new one',
    async (incoming) => {
      const response = await fetch(`${baseUrl}/health/live`, {
        headers: { 'x-request-id': incoming },
      });
      expect(response.headers.get('x-request-id')).toMatch(UUID);
    },
  );

  it('includes the request id in problem responses', async () => {
    const response = await fetch(`${baseUrl}/missing`, { headers: { 'x-request-id': 'r-404' } });
    expect((await problem(response)).requestId).toBe('r-404');
  });
});

describe('request bodies', () => {
  it('rejects unknown fields with a 400 problem+json naming them', async () => {
    const response = await postJson('/projects', '{"name":"Atlas","isAdmin":true}');
    expect(response.status).toBe(400);
    const body = await problem(response);
    expect(body).toMatchObject({ type: 'about:blank', title: 'Bad Request', status: 400 });
    expect(JSON.stringify(body.errors)).toContain('isAdmin');
  });

  it('rejects unknown fields in nested objects', async () => {
    const response = await postJson(
      '/projects',
      '{"name":"Atlas","settings":{"color":"blue","owner":"x"}}',
    );
    expect(response.status).toBe(400);
    expect((await problem(response)).errors?.[0]?.path).toBe('settings');
  });

  it('rejects a __proto__ field', async () => {
    const response = await postJson('/projects', '{"name":"Atlas","__proto__":{"isAdmin":true}}');
    expect(response.status).toBe(400);
    await problem(response);
  });

  it.each(['null', '[]', '"Atlas"', '{}'])('rejects the body %s with 400', async (body) => {
    const response = await postJson('/projects', body);
    expect(response.status).toBe(400);
    await problem(response);
  });

  it('rejects an empty JSON body with 400', async () => {
    const response = await fetch(`${baseUrl}/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });
    expect(response.status).toBe(400);
    await problem(response);
  });

  it('reports invalid values with their path', async () => {
    const response = await postJson('/projects', '{"name":""}');
    expect((await problem(response)).errors?.map((error) => error.path)).toEqual(['name']);
  });

  it('answers malformed JSON with 400 without quoting the body', async () => {
    const response = await postJson('/projects', '{"name": fictional-secret');
    expect(response.status).toBe(400);
    expect(JSON.stringify(await problem(response))).not.toContain('fictional-secret');
  });

  it('answers a body that is not JSON with 415', async () => {
    const response = await fetch(`${baseUrl}/projects`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'name=Atlas',
    });
    expect(response.status).toBe(415);
    await problem(response);
  });

  it('answers a body over the size limit with 413', async () => {
    const response = await postJson('/projects', JSON.stringify({ name: 'x'.repeat(200_000) }));
    expect(response.status).toBe(413);
    await problem(response);
  });

  it('gives a raw-body route the exact bytes, with the request context and the problem answers', async () => {
    const seen: { body?: string; requestId?: string | undefined } = {};
    const raw = await listen({
      rawBodyRoutes: (router) => {
        router.post('/hooks', rawBody('1kb'), (request, response) => {
          const body: unknown = request.body;
          if (!Buffer.isBuffer(body)) throw new HttpProblem(400);
          seen.body = body.toString('utf8');
          seen.requestId = getRequestContext()?.requestId;
          response.status(204).end();
        });
      },
      routes: () => undefined,
    });
    try {
      // Spacing and key order kept: a signature covers these bytes, not a parsed object.
      const sent = '{ "b": 1,  "a": 2 }';
      const accepted = await fetch(`${raw.url}/hooks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: sent,
      });
      expect(accepted.status).toBe(204);
      expect(seen.body).toBe(sent);
      expect(seen.requestId).toMatch(UUID);
      const tooLarge = await fetch(`${raw.url}/hooks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'x'.repeat(2048),
      });
      expect(tooLarge.status).toBe(413);
      expect(tooLarge.headers.get('content-type')).toContain('application/problem+json');
    } finally {
      await close(raw.server);
    }
  });

  it('rejects unknown query parameters', async () => {
    expect((await fetch(`${baseUrl}/projects?page=2`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/projects?page=2&debug=1`)).status).toBe(400);
  });

  it.each([
    ['/loose', '(root)'],
    ['/nested-loose', '(root).settings'],
  ])(
    'treats a schema that accepts unknown fields (%s) as a programming error',
    async (path, where) => {
      const response = await postJson(path, '{"name":"Atlas","settings":{"color":"blue"}}');
      expect(response.status).toBe(500);
      await problem(response);
      const failed = logLines.find((line) => line['msg'] === 'request failed');
      expect(JSON.stringify(failed?.['err'])).toContain(`must use z.strictObject`);
      expect(JSON.stringify(failed?.['err'])).toContain(where);
    },
  );
});

describe('errors', () => {
  it('answers unknown routes with a 404 problem', async () => {
    const response = await fetch(`${baseUrl}/missing`);
    expect(await problem(response)).toMatchObject({ status: 404, title: 'Not Found' });
  });

  it('answers a thrown HttpProblem with its status and detail', async () => {
    const response = await fetch(`${baseUrl}/conflict`);
    const body = await problem(response);
    expect(body).toMatchObject({ status: 409, detail: 'A project with this name exists.' });
    expect(body).not.toHaveProperty('code');
  });

  it('sends the code that tells one problem from another with the same status', async () => {
    const response = await fetch(`${baseUrl}/limit`);
    expect(await problem(response)).toMatchObject({ status: 409, code: 'plan-limit' });
  });

  it('keeps a 5xx HttpProblem status and detail', async () => {
    const response = await fetch(`${baseUrl}/maintenance`);
    expect(await problem(response)).toMatchObject({
      status: 503,
      detail: 'Down for maintenance.',
    });
  });

  it.each([200, 302, 399, 600, 404.5])(
    'refuses to build an HttpProblem with status %s',
    (status) => {
      expect(() => new HttpProblem(status)).toThrow(RangeError);
    },
  );

  it.each(['', 'Plan limit', 'plan_limit', '9-lives', 'x'.repeat(64)])(
    'refuses to build an HttpProblem with the code %j',
    (code) => {
      expect(() => new HttpProblem(409, { code })).toThrow(RangeError);
    },
  );

  it('answers a failure in an async route with a bare 500 and logs the error', async () => {
    const response = await fetch(`${baseUrl}/broken`);
    const body = await problem(response);
    expect(body).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      requestId: response.headers.get('x-request-id'),
    });
    const logged = logLines.find((line) => line['msg'] === 'request failed');
    expect(logged?.['level']).toBe('error');
    expect(JSON.stringify(logged?.['err'])).toContain('database password');
  });
});

describe('logging and headers', () => {
  it('logs the tenant of an operation with a tenantId path parameter on every line of the request', async () => {
    const tenantId = '7d0c6b1e-2f4a-4c1d-9a3e-5b6f7a8c9d0e';
    const response = await fetch(`${baseUrl}/v1/tenants/${tenantId}/notes`);
    expect(await response.json()).toEqual({ notes: [] });
    const line = await completedLine();
    expect(line['tenantId']).toBe(tenantId);
    expect(line['route']).toBe('/v1/tenants/:tenantId/notes');
    expect(logLines.find((entry) => entry['msg'] === 'listing notes')?.['tenantId']).toBe(tenantId);
  });

  it('logs a request the authorization check refused under the tenant it asked for', async () => {
    const tenantId = '2c4e6a8b-0d1f-4a3c-8e5b-7d9f1a3c5e70';
    expect((await fetch(`${baseUrl}/v1/tenants/${tenantId}/vault`)).status).toBe(403);
    expect(await completedLine()).toMatchObject({ tenantId, status: 403 });
  });

  it('logs no tenant for a tenantId that fails its schema, nor for plain routes', async () => {
    expect((await fetch(`${baseUrl}/v1/tenants/not-a-uuid/notes`)).status).toBe(400);
    expect((await completedLine())['tenantId']).toBeUndefined();
    logLines.length = 0;
    await fetch(`${baseUrl}/tenants/7d0c6b1e-2f4a-4c1d-9a3e-5b6f7a8c9d0e/projects/p1`);
    expect((await completedLine())['tenantId']).toBeUndefined();
  });

  it('logs one line per request without the query string, body or authorization', async () => {
    await postJson('/projects?token=abc', '{"name":"fictional-body-value"}', {
      authorization: 'Bearer fictional-token-value',
    });
    await completedLine();
    const raw = JSON.stringify(logLines);
    expect(logLines.filter((line) => line['msg'] === 'request completed')).toHaveLength(1);
    expect(raw).not.toContain('fictional-body-value');
    expect(raw).not.toContain('fictional-token-value');
    expect(raw).not.toContain('token=abc');
  });

  it('logs the route template, not path parameters that may carry tokens', async () => {
    await fetch(`${baseUrl}/invitations/fictional-invite-token`);
    const line = await completedLine();
    expect(line).toMatchObject({ route: '/invitations/:token', status: 200 });
    expect(JSON.stringify(logLines)).not.toContain('fictional-invite-token');
  });

  it('logs the template of a mounted router, without the values of its mount parameters', async () => {
    await fetch(`${baseUrl}/tenants/fictional-tenant-7/projects/fictional-project-9`);
    const line = await completedLine();
    expect(line).toMatchObject({ route: '/tenants/:tenantId/projects/:projectId', status: 204 });
    expect(JSON.stringify(logLines)).not.toContain('fictional-tenant-7');
  });

  it('logs no path for requests that match no route, since it may carry a token', async () => {
    await fetch(`${baseUrl}/reset/fictional-reset-code`);
    const line = await completedLine();
    expect(line).toMatchObject({ route: null, status: 404 });
    expect(line).not.toHaveProperty('path');
    expect(JSON.stringify(logLines)).not.toContain('fictional-reset-code');
  });

  it('sets defensive headers and hides the framework', async () => {
    const response = await fetch(`${baseUrl}/health/live`);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.has('x-powered-by')).toBe(false);
  });
});

describe('health', () => {
  it('reports liveness', async () => {
    const response = await fetch(`${baseUrl}/health/live`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('reports readiness when every check passes', async () => {
    const response = await fetch(`${baseUrl}/health/ready`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'ok',
      checks: { database: 'ok', broker: 'ok' },
    });
  });

  it('answers 503 naming the failed check, keeping error details in the log', async () => {
    database = 'down';
    const response = await fetch(`${baseUrl}/health/ready`);
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      status: 'unavailable',
      checks: { database: 'failed', broker: 'ok' },
    });
    expect(text).not.toContain('ECONNREFUSED');
    expect(JSON.stringify(logLines)).toContain('ECONNREFUSED');
  });

  it('fails a check that does not answer within the time limit', async () => {
    database = 'hanging';
    const started = Date.now();
    const response = await fetch(`${baseUrl}/health/ready`);
    expect(response.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(JSON.stringify(logLines)).toContain('timed out after 200 ms');
  });

  it('reuses a readiness result for one second by default, then checks again', async () => {
    let calls = 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = await listen({
      readiness: {
        database: () => {
          calls += 1;
          return Promise.resolve();
        },
      },
      routes: () => undefined,
    });
    try {
      await fetch(`${app.url}/health/ready`);
      vi.advanceTimersByTime(999);
      await fetch(`${app.url}/health/ready`);
      expect(calls).toBe(1);
      vi.advanceTimersByTime(1);
      await fetch(`${app.url}/health/ready`);
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
      await close(app.server);
    }
  });

  it('shares one run between concurrent probes and reuses the result briefly', async () => {
    let calls = 0;
    const cached = await listen({
      readinessCacheMs: 60_000,
      readiness: {
        database: async () => {
          calls += 1;
          await new Promise((resolve) => setTimeout(resolve, 50));
        },
      },
      routes: () => undefined,
    });
    try {
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => fetch(`${cached.url}/health/ready`)),
      );
      expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
      await fetch(`${cached.url}/health/ready`);
      expect(calls).toBe(1);
    } finally {
      await close(cached.server);
    }
  });
});
