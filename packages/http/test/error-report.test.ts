import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { reportError } from '@workspace/error-reporting/node';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createHttpApp, HttpProblem, registerOperations } from '../src/index.ts';

// Failures of a service go to error reporting (docs/adr/0027) with the tenant id and the request id
// only; refusals (4xx) are the client's business and are not reported. The reporter itself is
// tested in @workspace/error-reporting; here it is replaced to see what the error handler gives it.

vi.mock('@workspace/error-reporting/node', () => ({ reportError: vi.fn() }));

const TENANT = '5e7a9c1b-3d5f-4b7d-9f1a-3c5e7a9c1b30';
let server: Server;
let url: string;

beforeAll(async () => {
  const app = createHttpApp({
    logger: createLogger({ name: 'error-report-test', level: 'silent' }),
    routes: (router) => {
      registerOperations(
        router,
        [
          {
            operationId: 'failing',
            method: 'get',
            path: '/v1/tenants/:tenantId/failing',
            summary: 'Fails',
            permission: 'fictional.read',
            params: z.strictObject({ tenantId: z.uuid() }),
            responses: { 204: { description: 'Never' } },
          },
          {
            operationId: 'refusing',
            method: 'get',
            path: '/v1/tenants/:tenantId/refusing',
            summary: 'Refuses',
            permission: 'fictional.read',
            params: z.strictObject({ tenantId: z.uuid() }),
            responses: { 204: { description: 'Never' } },
          },
          {
            operationId: 'unguarded',
            method: 'post',
            path: '/v1/tenants/:tenantId/unguarded',
            summary: 'Fails without a permission check',
            params: z.strictObject({ tenantId: z.uuid() }),
            body: z.strictObject({ password: z.string() }),
            responses: { 204: { description: 'Never' } },
          },
        ],
        {
          failing: () => {
            throw new Error('fictional failure');
          },
          refusing: () => {
            throw new HttpProblem(409);
          },
          unguarded: () => {
            throw new Error('fictional failure before any permission check');
          },
        },
        // Lets every request through: the permission check itself is tested in @workspace/authz.
        { authorize: () => () => Promise.resolve() },
      );
      router.get('/v1/untenanted', () => {
        throw new Error('fictional failure without a tenant');
      });
    },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  vi.mocked(reportError).mockClear();
});

it('reports a failure with the authorized tenant id and the request id, and nothing else', async () => {
  const response = await fetch(`${url}/v1/tenants/${TENANT}/failing`, {
    headers: {
      'x-request-id': 'req-fictional-1',
      cookie: 'session=fictional-session-id',
      authorization: 'Bearer fictional.bearer.token',
    },
  });
  expect(response.status).toBe(500);
  expect(reportError).toHaveBeenCalledTimes(1);
  const [error, context] = vi.mocked(reportError).mock.calls[0] ?? [];
  expect(error).toBeInstanceOf(Error);
  expect(context).toEqual({ tenantId: TENANT, requestId: 'req-fictional-1' });
});

it('reports a failure outside a tenant with the request id only', async () => {
  const response = await fetch(`${url}/v1/untenanted`);
  expect(response.status).toBe(500);
  expect(reportError).toHaveBeenCalledTimes(1);
  const [, context] = vi.mocked(reportError).mock.calls[0] ?? [];
  expect(context).toEqual({ tenantId: undefined, requestId: response.headers.get('x-request-id') });
});

it('leaves out a tenant that no permission check has authorized the caller for', async () => {
  const response = await fetch(`${url}/v1/tenants/${TENANT}/unguarded`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-request-id': 'req-fictional-2' },
    body: JSON.stringify({ password: 'fictional-password' }),
  });
  expect(response.status).toBe(500);
  expect(reportError).toHaveBeenCalledTimes(1);
  const [, context] = vi.mocked(reportError).mock.calls[0] ?? [];
  expect(context).toEqual({ tenantId: undefined, requestId: 'req-fictional-2' });
});

it('does not report a refusal', async () => {
  expect((await fetch(`${url}/v1/tenants/${TENANT}/refusing`)).status).toBe(409);
  expect((await fetch(`${url}/v1/tenants/not-a-uuid/failing`)).status).toBe(400);
  expect((await fetch(`${url}/v1/nowhere`)).status).toBe(404);
  expect(reportError).not.toHaveBeenCalled();
});
