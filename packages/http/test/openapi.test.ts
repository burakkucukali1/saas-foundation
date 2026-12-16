import type { AddressInfo } from 'node:net';
import { createLogger } from '@workspace/logger';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  buildOpenApiDocument,
  createHttpApp,
  HttpProblem,
  registerOperations,
  type ApiOperation,
} from '../src/index.ts';

const item = z.strictObject({ id: z.uuid(), name: z.string().min(1).max(50) });

const operations = [
  {
    operationId: 'createItem',
    method: 'post',
    path: '/items',
    summary: 'Create an item',
    body: z.strictObject({ name: z.string().min(1).max(50) }),
    responses: { 201: { description: 'Created', schema: item } },
  },
  {
    operationId: 'getItem',
    method: 'get',
    path: '/items/:itemId',
    summary: 'Get an item',
    params: z.strictObject({ itemId: z.uuid() }),
    responses: { 200: { description: 'The item', schema: item } },
    problems: [404],
  },
  {
    operationId: 'listItems',
    method: 'get',
    path: '/items',
    summary: 'List items',
    query: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(20) }),
    responses: { 200: { description: 'Items', schema: z.array(item) } },
  },
] as const satisfies readonly ApiOperation[];

const INFO = { title: 'Items', version: '1.0.0' };

describe('buildOpenApiDocument', () => {
  const document = buildOpenApiDocument(INFO, operations);
  const paths = document['paths'] as Record<string, Record<string, Record<string, unknown>>>;

  it('describes every operation under its OpenAPI path, plus the health probes', () => {
    expect(document['openapi']).toBe('3.1.1');
    expect(Object.keys(paths).sort()).toEqual([
      '/health/live',
      '/health/ready',
      '/items',
      '/items/{itemId}',
    ]);
    expect(Object.keys(paths['/items'] ?? {}).sort()).toEqual(['get', 'post']);
  });

  it('takes request and response schemas from Zod, strict and without the dialect marker', () => {
    expect(paths['/items']?.['post']).toMatchObject({
      operationId: 'createItem',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: { name: { type: 'string', minLength: 1, maxLength: 50 } },
              required: ['name'],
              additionalProperties: false,
            },
          },
        },
      },
    });
    expect(JSON.stringify(document)).not.toContain('$schema');
  });

  it('turns params and query schemas into parameters', () => {
    expect(paths['/items/{itemId}']?.['get']?.['parameters']).toEqual([
      {
        name: 'itemId',
        in: 'path',
        required: true,
        schema: expect.objectContaining({ type: 'string', format: 'uuid' }) as unknown,
      },
    ]);
    expect(paths['/items']?.['get']?.['parameters']).toEqual([
      {
        name: 'limit',
        in: 'query',
        required: false,
        schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
    ]);
  });

  it('documents problem responses: 400 for input, 415 for bodies, listed ones, and 500', () => {
    const statuses = (operation: Record<string, unknown> | undefined) =>
      Object.keys(operation?.['responses'] ?? {});
    expect(statuses(paths['/items']?.['post'])).toEqual(['201', '400', '415', '500']);
    expect(statuses(paths['/items/{itemId}']?.['get'])).toEqual(['200', '400', '404', '500']);
    expect(paths['/items/{itemId}']?.['get']?.['responses']).toMatchObject({
      404: {
        description: 'Not Found',
        content: {
          'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } },
        },
      },
    });
  });

  it('refuses duplicate operation ids and routes', () => {
    const [first] = operations;
    expect(() => buildOpenApiDocument(INFO, [first, { ...first, path: '/other' }])).toThrow(
      'Duplicate operationId createItem',
    );
    expect(() =>
      buildOpenApiDocument(INFO, [first, { ...first, operationId: 'createItemAgain' }]),
    ).toThrow('Duplicate operation POST /items');
  });

  it('refuses paths whose placeholders differ from the params schema, or that it cannot describe', () => {
    const getItem = operations[1];
    expect(() => buildOpenApiDocument(INFO, [{ ...getItem, path: '/items/:id' }])).toThrow(
      'getItem: path parameters [id] differ from the params schema [itemId]',
    );
    const withoutParams: ApiOperation = {
      operationId: getItem.operationId,
      method: getItem.method,
      path: getItem.path,
      summary: getItem.summary,
      responses: getItem.responses,
    };
    expect(() => buildOpenApiDocument(INFO, [withoutParams])).toThrow(
      'path parameters [itemId] differ from the params schema []',
    );
    expect(() => buildOpenApiDocument(INFO, [{ ...getItem, path: '/items/:itemId{/:x}' }])).toThrow(
      'unsupported path syntax',
    );
    expect(() => buildOpenApiDocument(INFO, [{ ...getItem, path: '/items/*splat' }])).toThrow(
      'unsupported path syntax',
    );
  });

  it('refuses schemas that JSON cannot represent', () => {
    expect(() =>
      buildOpenApiDocument(INFO, [
        {
          operationId: 'when',
          method: 'get',
          path: '/when',
          summary: 'Date',
          responses: { 200: { description: 'A date', schema: z.date() } },
        },
      ]),
    ).toThrow('Date cannot be represented in JSON Schema');
  });
});

describe('registerOperations', () => {
  const logger = createLogger({ name: 'openapi-test', level: 'silent' });

  it('serves each handler at its operation, with input parsed by the operation schemas', async () => {
    const received: unknown[] = [];
    const app = createHttpApp({
      logger,
      routes: (router) => {
        registerOperations(router, operations, {
          createItem: ({ body }, _request, response) => {
            response.status(201).json({ id: '00000000-0000-4000-8000-000000000001', ...body });
          },
          getItem: ({ params }, _request, response) => {
            response.json({ id: params.itemId, name: 'fictional' });
          },
          listItems: (input, _request, response) => {
            received.push(input);
            response.json([]);
          },
        });
      },
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    try {
      const created = await fetch(`${base}/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Atlas' }),
      });
      expect(created.status).toBe(201);
      const id = '00000000-0000-4000-8000-000000000002';
      expect(await (await fetch(`${base}/items/${id}`)).json()).toEqual({ id, name: 'fictional' });
      const invalid = await fetch(`${base}/items/not-a-uuid`);
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({
        detail: 'The path parameters are invalid.',
        errors: [{ path: 'itemId' }],
      });
      // Defaults and coercion come from the operation's schema; unknown parameters are refused.
      expect((await fetch(`${base}/items`)).status).toBe(200);
      expect(received).toEqual([{ params: undefined, query: { limit: 20 }, body: undefined }]);
      expect((await fetch(`${base}/items?limit=0`)).status).toBe(400);
      expect((await fetch(`${base}/items?unknown=1`)).status).toBe(400);
      const wrongType = await fetch(`${base}/items`, { method: 'POST', body: 'name=Atlas' });
      expect(wrongType.status).toBe(415);
      expect(received).toHaveLength(1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('refuses a missing or an unknown handler at run time too', () => {
    const app = createHttpApp({ logger, routes: () => undefined });
    const handler = () => undefined;
    expect(() => {
      // @ts-expect-error -- listItems is missing
      registerOperations(app, operations, { createItem: handler, getItem: handler });
    }).toThrow('No handler for listItems');
    expect(() => {
      registerOperations(app, operations, {
        createItem: handler,
        getItem: handler,
        listItems: handler,
        // @ts-expect-error -- no such operation
        deleteItem: handler,
      });
    }).toThrow('Handlers without an operation: deleteItem');
  });
});

describe('operations with a permission', () => {
  const logger = createLogger({ name: 'openapi-test', level: 'silent' });
  const guarded = [
    {
      operationId: 'getGuardedItem',
      method: 'get',
      path: '/items/:itemId',
      summary: 'Get an item',
      params: z.strictObject({ itemId: z.uuid() }),
      responses: { 200: { description: 'The item', schema: item } },
      permission: 'items.items.read',
      resource: { type: 'item', param: 'itemId' },
    },
  ] as const satisfies readonly ApiOperation[];

  it('publishes the permission, bearer security and the 401, 403 and 503 problems', () => {
    const document = buildOpenApiDocument(INFO, guarded);
    const operation = (
      document['paths'] as Record<string, Record<string, Record<string, unknown>>>
    )['/items/{itemId}']?.['get'];
    expect(operation).toMatchObject({
      security: [{ bearer: [] }],
      'x-permission': 'items.items.read',
      'x-permission-resource': { type: 'item', param: 'itemId' },
    });
    expect(Object.keys(operation?.['responses'] ?? {}).sort()).toEqual([
      '200',
      '400',
      '401',
      '403',
      '500',
      '503',
    ]);
    expect(document['components']).toMatchObject({
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
    });
    // Without permissions, no security scheme.
    expect(buildOpenApiDocument(INFO, operations)['components']).not.toHaveProperty(
      'securitySchemes',
    );
  });

  it('publishes bearer security and 401 for an operation that only needs a token', () => {
    const plain = {
      operationId: 'getItem',
      method: 'get',
      path: '/items/:itemId',
      summary: 'Get an item',
      params: z.strictObject({ itemId: z.uuid() }),
      responses: { 200: { description: 'The item', schema: item } },
      authenticated: true,
    } as const satisfies ApiOperation;
    const document = buildOpenApiDocument(INFO, [plain]);
    const operation = (
      document['paths'] as Record<string, Record<string, Record<string, unknown>>>
    )['/items/{itemId}']?.['get'];
    expect(operation).toMatchObject({ security: [{ bearer: [] }] });
    expect(operation).not.toHaveProperty('x-permission');
    expect(Object.keys(operation?.['responses'] ?? {}).sort()).toEqual([
      '200',
      '400',
      '401',
      '500',
    ]);
    expect(document['components']).toHaveProperty('securitySchemes');
  });

  it('refuses to register a permission that no authorize option checks', () => {
    const router = { get: () => undefined, post: () => undefined } as unknown as Parameters<
      typeof registerOperations
    >[0];
    const handlers = { getGuardedItem: () => undefined };
    expect(() => {
      registerOperations(router, guarded, handlers);
    }).toThrow('Operations declare a permission but no authorize option checks it: getGuardedItem');
  });

  it('refuses a resource parameter that is not in the path', () => {
    expect(() =>
      buildOpenApiDocument(INFO, [{ ...guarded[0], resource: { type: 'item', param: 'other' } }]),
    ).toThrow('the resource parameter other is not in the path');
  });

  it('runs the guard on parsed input before the handler, and stops when it refuses', async () => {
    const seen: unknown[] = [];
    const handled: string[] = [];
    const app = createHttpApp({
      logger,
      routes: (router) => {
        registerOperations(
          router,
          guarded,
          {
            getGuardedItem: ({ params }, _request, response) => {
              handled.push(params.itemId);
              response.json({ id: params.itemId, name: 'fictional' });
            },
          },
          {
            authorize: (operation) => {
              expect(operation.permission).toBe('items.items.read');
              return (input) => {
                seen.push(input.params);
                const { itemId } = input.params as { itemId: string };
                return itemId.endsWith('1')
                  ? Promise.resolve()
                  : Promise.reject(new HttpProblem(403));
              };
            },
          },
        );
      },
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    try {
      const allowed = '00000000-0000-4000-8000-000000000001';
      const refused = '00000000-0000-4000-8000-000000000002';
      expect((await fetch(`${base}/items/${allowed}`)).status).toBe(200);
      expect((await fetch(`${base}/items/${refused}`)).status).toBe(403);
      // Invalid input is refused before the guard sees it.
      expect((await fetch(`${base}/items/not-a-uuid`)).status).toBe(400);
      expect(seen).toEqual([{ itemId: allowed }, { itemId: refused }]);
      expect(handled).toEqual([allowed]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
