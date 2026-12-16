import type { AddressInfo } from 'node:net';
import {
  InvalidTokenError,
  requireAuthentication,
  type AccessTokenVerifier,
} from '@workspace/auth';
import { createHttpApp, registerOperations, type ApiOperation } from '@workspace/http';
import { createLogger } from '@workspace/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AccessUnavailableError,
  authorizeOperations,
  type AccessCheck,
  type AccessClient,
} from '../src/index.ts';

const logger = createLogger({ name: 'authz-test', level: 'silent' });
const TENANT = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b01';
const NOTE = '9e8d7c6b-5a49-4382-a716-05f4e3d2c103';

/** Accepts `token-of-<subject>`. */
const verifier: AccessTokenVerifier = {
  verify(token) {
    const subject = /^token-of-(.+)$/.exec(token)?.[1];
    if (subject === undefined) return Promise.reject(new InvalidTokenError('expired'));
    return Promise.resolve({
      subject,
      username: undefined,
      clientId: 'web',
      sessionId: undefined,
      expiresAt: new Date('2026-12-16T12:00:00.000Z'),
    });
  },
};

/** An access client that answers from `decide` and records the checks. */
function fakeClient(decide: (check: AccessCheck) => boolean | Error): {
  client: AccessClient;
  checks: AccessCheck[];
} {
  const checks: AccessCheck[] = [];
  return {
    checks,
    client: {
      isAllowed(check) {
        checks.push(check);
        const answer = decide(check);
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      forgetSubject: () => undefined,
      forgetTenant: () => undefined,
      forgetAll: () => undefined,
      size: 0,
    },
  };
}

const operations = [
  {
    operationId: 'listNotes',
    method: 'get',
    path: '/tenants/:tenantId/notes',
    summary: 'List notes',
    params: z.strictObject({ tenantId: z.uuid() }),
    responses: { 200: { description: 'Notes' } },
    permission: 'access.roles.read',
  },
  {
    operationId: 'getNote',
    method: 'get',
    path: '/tenants/:tenantId/notes/:noteId',
    summary: 'Get a note',
    params: z.strictObject({ tenantId: z.uuid(), noteId: z.uuid() }),
    responses: { 200: { description: 'The note' } },
    permission: 'access.roles.read',
    resource: { type: 'note', param: 'noteId' },
  },
] as const satisfies readonly ApiOperation[];

const servers: { close(callback: () => void): void }[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(resolve);
    });
  }
});

async function serve(client: AccessClient): Promise<string> {
  const app = createHttpApp({
    logger,
    routes: (router) => {
      router.use(requireAuthentication(verifier, logger));
      registerOperations(
        router,
        operations,
        {
          listNotes: (_input, _request, response) => {
            response.json({ items: [] });
          },
          getNote: (_input, _request, response) => {
            response.json({});
          },
        },
        { authorize: authorizeOperations(client, logger) },
      );
    },
  });
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

describe('authorizeOperations', () => {
  it("asks for the operation's permission in the path's tenant, as the verified caller", async () => {
    const { client, checks } = fakeClient(() => true);
    const base = await serve(client);
    const response = await fetch(`${base}/tenants/${TENANT}/notes/${NOTE}`, {
      headers: { authorization: 'Bearer token-of-user-a' },
    });
    expect(response.status).toBe(200);
    expect(checks).toEqual([
      {
        token: 'token-of-user-a',
        subject: 'user-a',
        tenantId: TENANT,
        permission: 'access.roles.read',
        resource: { type: 'note', id: NOTE },
      },
    ]);
  });

  it('answers 403 when the access service denies, and 503 when it gives no decision', async () => {
    const { client } = fakeClient((check) =>
      check.subject === 'user-b' ? new AccessUnavailableError('status 500') : false,
    );
    const base = await serve(client);
    const denied = await fetch(`${base}/tenants/${TENANT}/notes`, {
      headers: { authorization: 'Bearer token-of-user-a' },
    });
    expect(denied.status).toBe(403);
    const unavailable = await fetch(`${base}/tenants/${TENANT}/notes`, {
      headers: { authorization: 'Bearer token-of-user-b' },
    });
    expect(unavailable.status).toBe(503);
  });

  it('asks nothing without a valid token or with invalid input', async () => {
    const { client, checks } = fakeClient(() => true);
    const base = await serve(client);
    expect((await fetch(`${base}/tenants/${TENANT}/notes`)).status).toBe(401);
    expect(
      (
        await fetch(`${base}/tenants/not-a-tenant/notes`, {
          headers: { authorization: 'Bearer token-of-user-a' },
        })
      ).status,
    ).toBe(400);
    expect(checks).toEqual([]);
  });

  it.each([
    ['without a permission', { permission: undefined }, 'every operation needs a permission'],
    [
      'with a permission outside the catalog',
      { permission: 'access.roles.delete-all' },
      'is not in the permission catalog',
    ],
    [
      'without a tenant in the path',
      { path: '/notes', params: undefined },
      'the path must carry :tenantId',
    ],
    [
      'whose tenant parameter only starts with tenantId',
      {
        path: '/tenants/:tenantIdOther/notes',
        params: z.strictObject({ tenantIdOther: z.uuid() }),
      },
      'the path must carry :tenantId',
    ],
    [
      'with an invalid resource type',
      { resource: { type: 'Note', param: 'tenantId' } },
      'invalid resource type',
    ],
  ])('refuses at start-up an operation %s', (_case, change, message) => {
    const { client } = fakeClient(() => true);
    const operation = { ...operations[0], ...change } as ApiOperation;
    expect(() => authorizeOperations(client, logger)(operation)).toThrow(message);
  });

  it('keeps the app from being built when an operation names no permission', () => {
    const { client } = fakeClient(() => true);
    const withoutPermission = {
      operationId: 'listNotes',
      method: 'get',
      path: '/tenants/:tenantId/notes',
      summary: 'List notes',
      params: z.strictObject({ tenantId: z.uuid() }),
      responses: { 200: { description: 'Notes' } },
    } as const satisfies ApiOperation;
    expect(() =>
      createHttpApp({
        logger,
        routes: (router) => {
          registerOperations(
            router,
            [withoutPermission],
            { listNotes: () => undefined },
            { authorize: authorizeOperations(client, logger) },
          );
        },
      }),
    ).toThrow('every operation needs a permission');
  });
});
