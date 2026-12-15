import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { HttpProblem, PROBLEM_CONTENT_TYPE } from './problem.ts';
import { HEALTH_PATH_PREFIX } from './request-context.ts';
import { parseBody, parseParams, parseQuery } from './validation.ts';

// One description of each operation drives both the Express routes and the OpenAPI document, so the
// published contract cannot drift from what the service serves. Schemas come from Zod 4's own JSON
// Schema export; OpenAPI 3.1 uses JSON Schema 2020-12 directly.

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface ApiResponse {
  readonly description: string;
  /** JSON body of the response; omit for responses without a body (204). */
  readonly schema?: z.ZodType;
}

export interface ApiOperation {
  readonly operationId: string;
  readonly method: HttpMethod;
  /** Express-style path, for example `/notes/:noteId`. */
  readonly path: string;
  readonly summary: string;
  /** Strict object schemas, parsed with parseParams, parseQuery and parseBody. */
  readonly params?: z.ZodType;
  readonly query?: z.ZodType;
  readonly body?: z.ZodType;
  /** Success responses by status. */
  readonly responses: Readonly<Record<number, ApiResponse>>;
  /**
   * Client error statuses the operation answers with a problem document, besides 400 (added when it
   * takes params, query or body) and 500 (always added).
   */
  readonly problems?: readonly number[];
}

export interface ApiInfo {
  readonly title: string;
  readonly version: string;
  readonly description?: string;
}

/** Output type of an operation's schema for `key`, or undefined when it has none. */
type Parsed<Operation, Key extends 'params' | 'query' | 'body'> =
  Operation extends Readonly<Record<Key, infer Schema extends z.ZodType>>
    ? z.output<Schema>
    : undefined;

/** The request input, parsed by registerOperations with the operation's own schemas. */
export interface OperationInput<Operation extends ApiOperation> {
  readonly params: Parsed<Operation, 'params'>;
  readonly query: Parsed<Operation, 'query'>;
  readonly body: Parsed<Operation, 'body'>;
}

export type OperationHandler<Operation extends ApiOperation> = (
  input: OperationInput<Operation>,
  request: Request,
  response: Response,
) => void | Promise<void>;

/** One handler per operation, keyed by operationId; each gets its operation's parsed input. */
export type OperationHandlers<Operations extends readonly ApiOperation[]> = {
  readonly [Id in Operations[number]['operationId']]: OperationHandler<
    Extract<Operations[number], { readonly operationId: Id }>
  >;
};

/**
 * A handler of any operation. Declared through a method so that parameters are compared bivariantly:
 * handlers expecting narrower input are accepted, because registerOperations produces exactly that
 * input with the operation's own schemas.
 */
type AnyOperationHandler = {
  handle(
    input: { readonly params: unknown; readonly query: unknown; readonly body: unknown },
    request: Request,
    response: Response,
  ): void | Promise<void>;
}['handle'];

type JsonSchema = Record<string, unknown>;

function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  const result: JsonSchema = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io,
    unrepresentable: 'throw',
  });
  // The dialect is set once for the whole document by OpenAPI 3.1.
  delete result['$schema'];
  return result;
}

const PATH_PLACEHOLDER = /:([A-Za-z_][A-Za-z0-9_]*)/g;

/** `/notes/:noteId` -> `/notes/{noteId}` */
function openApiPath(path: string): string {
  return path.replace(PATH_PLACEHOLDER, '{$1}');
}

function parameters(schema: z.ZodType | undefined, location: 'path' | 'query'): JsonSchema[] {
  if (schema === undefined) return [];
  const object = jsonSchema(schema, 'input');
  const properties = (object['properties'] ?? {}) as Record<string, JsonSchema>;
  const required = new Set((object['required'] ?? []) as string[]);
  return Object.entries(properties).map(([name, property]) => ({
    name,
    in: location,
    required: location === 'path' || required.has(name),
    schema: property,
  }));
}

const PROBLEM_REF = { $ref: '#/components/schemas/Problem' };

const PROBLEM_SCHEMA: JsonSchema = {
  type: 'object',
  description: 'RFC 9457 problem details.',
  properties: {
    type: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'integer' },
    detail: { type: 'string' },
    requestId: { type: 'string' },
    errors: {
      type: 'array',
      items: {
        type: 'object',
        properties: { path: { type: 'string' }, message: { type: 'string' } },
        required: ['path', 'message'],
      },
    },
  },
  required: ['type', 'title', 'status'],
};

function problemStatuses(operation: ApiOperation): number[] {
  const takesInput = [operation.params, operation.query, operation.body].some(
    (schema) => schema !== undefined,
  );
  const statuses = new Set([...(takesInput ? [400] : []), ...(operation.problems ?? []), 500]);
  if (operation.body !== undefined) statuses.add(415);
  return [...statuses].sort((a, b) => a - b);
}

function operationObject(operation: ApiOperation): JsonSchema {
  const responses: Record<string, JsonSchema> = {};
  for (const [status, response] of Object.entries(operation.responses)) {
    responses[status] = {
      description: response.description,
      ...(response.schema === undefined
        ? {}
        : { content: { 'application/json': { schema: jsonSchema(response.schema, 'output') } } }),
    };
  }
  for (const status of problemStatuses(operation)) {
    responses[String(status)] = {
      description: new HttpProblem(status).title,
      content: { [PROBLEM_CONTENT_TYPE]: { schema: PROBLEM_REF } },
    };
  }
  const parameterList = [
    ...parameters(operation.params, 'path'),
    ...parameters(operation.query, 'query'),
  ];
  return {
    operationId: operation.operationId,
    summary: operation.summary,
    ...(parameterList.length === 0 ? {} : { parameters: parameterList }),
    ...(operation.body === undefined
      ? {}
      : {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: jsonSchema(operation.body, 'input') } },
          },
        }),
    responses,
  };
}

const HEALTH_OPERATIONS: Readonly<Record<string, Record<string, JsonSchema>>> = {
  [`${HEALTH_PATH_PREFIX}live`]: {
    get: {
      operationId: 'getLiveness',
      summary: 'Liveness probe',
      responses: { '200': { description: 'The process is running.' } },
    },
  },
  [`${HEALTH_PATH_PREFIX}ready`]: {
    get: {
      operationId: 'getReadiness',
      summary: 'Readiness probe; names failed checks only',
      responses: {
        '200': { description: 'Every dependency is usable.' },
        '503': { description: 'A dependency is not usable.' },
      },
    },
  },
};

/**
 * Throws when the path uses syntax the document cannot describe (Express 5 optional parts and
 * wildcards) or when its placeholders and the params schema name different parameters.
 */
function assertPathMatchesParams(operation: ApiOperation): void {
  if (/[*?{}()]/.test(operation.path)) {
    throw new Error(`${operation.operationId}: unsupported path syntax in ${operation.path}`);
  }
  const inPath = [...operation.path.matchAll(PATH_PLACEHOLDER)].map((match) => match[1]).sort();
  const inSchema = parameters(operation.params, 'path')
    .map((parameter) => String(parameter['name']))
    .sort();
  if (inPath.join() !== inSchema.join()) {
    throw new Error(
      `${operation.operationId}: path parameters [${inPath.join(', ')}] differ from the params schema [${inSchema.join(', ')}]`,
    );
  }
}

/**
 * Throws on duplicate operation ids or method/path pairs, which would make the document ambiguous,
 * and on paths that do not match their params schema.
 */
function assertUnique(operations: readonly ApiOperation[]): void {
  const ids = new Set<string>();
  const routes = new Set<string>();
  for (const operation of operations) {
    assertPathMatchesParams(operation);
    const route = `${operation.method.toUpperCase()} ${operation.path}`;
    if (ids.has(operation.operationId))
      throw new Error(`Duplicate operationId ${operation.operationId}`);
    if (routes.has(route)) throw new Error(`Duplicate operation ${route}`);
    ids.add(operation.operationId);
    routes.add(route);
  }
}

/** OpenAPI 3.1 document for the operations, the health endpoints and the problem format. */
export function buildOpenApiDocument(
  info: ApiInfo,
  operations: readonly ApiOperation[],
): Record<string, unknown> {
  assertUnique(operations);
  const paths: Record<string, Record<string, JsonSchema>> = { ...HEALTH_OPERATIONS };
  for (const operation of operations) {
    const path = openApiPath(operation.path);
    paths[path] = { ...paths[path], [operation.method]: operationObject(operation) };
  }
  return {
    openapi: '3.1.1',
    info,
    paths,
    components: { schemas: { Problem: PROBLEM_SCHEMA } },
  };
}

/**
 * Registers one handler per operation, at the operation's method and path. The handler map is keyed
 * by operationId, so a missing or extra handler is a type error; it is also checked at run time.
 * Params, query and body are parsed with the operation's own schemas (400 or 415 problems when
 * invalid) before the handler runs, so a handler cannot validate against a different schema than
 * the published one.
 */
export function registerOperations<const Operations extends readonly ApiOperation[]>(
  router: Pick<Router, HttpMethod>,
  operations: Operations,
  handlers: OperationHandlers<Operations>,
): void {
  assertUnique(operations);
  const byId: Readonly<Record<string, AnyOperationHandler | undefined>> = handlers;
  const known = new Set(operations.map((operation) => operation.operationId));
  const extra = Object.keys(byId).filter((id) => !known.has(id));
  if (extra.length > 0) throw new Error(`Handlers without an operation: ${extra.join(', ')}`);
  for (const operation of operations) {
    const handler = byId[operation.operationId];
    if (handler === undefined) throw new Error(`No handler for ${operation.operationId}`);
    router[operation.method](operation.path, async (request, response) => {
      const input = {
        params: operation.params === undefined ? undefined : parseParams(operation.params, request),
        query: operation.query === undefined ? undefined : parseQuery(operation.query, request),
        body: operation.body === undefined ? undefined : parseBody(operation.body, request),
      };
      await handler(input, request, response);
    });
  }
}
