import { z } from 'zod';

// The shared core of the web app's API calls: the backend-for-frontend calls the services with it
// (adding the user's token on the server), and the browser calls the backend-for-frontend with it.
// Every response body is parsed with Zod; nothing unparsed reaches a component.

/** An RFC 9457 problem, as the services and the backend-for-frontend answer errors. */
const problemSchema = z.looseObject({
  title: z.string().max(200).optional(),
  detail: z.string().max(1000).optional(),
  /** Which problem of several with this status (docs/adr/0049); one of another shape is dropped. */
  code: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,62}$/)
    .optional()
    .catch(undefined),
});

export type Problem = z.infer<typeof problemSchema>;

/** A response that is not 2xx, or one whose body does not match its schema (status 502). */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly status: number;
  readonly problem: Problem | undefined;

  constructor(status: number, problem?: Problem, message?: string) {
    super(message ?? problem?.title ?? `The request failed with status ${String(status)}.`);
    this.status = status;
    this.problem = problem;
  }
}

/**
 * A path whose interpolated values are each exactly one path segment: apiPath`/tenants/${slug}`.
 * Empty values, `.` and `..` throw: a URL would resolve them into another path.
 */
export function apiPath(strings: TemplateStringsArray, ...values: readonly string[]): string {
  for (const value of values) {
    if (value === '' || value === '.' || value === '..') {
      throw new Error('A path value must be a non-empty segment other than . and ..');
    }
  }
  return strings.reduce(
    (path, part, index) =>
      path + part + (index < values.length ? encodeURIComponent(values[index] ?? '') : ''),
    '',
  );
}

export interface ApiClientOptions {
  /** Origin and base path, such as http://tenancy:3000 or the page's own origin. */
  readonly baseUrl: string | URL;
  /** Headers added to every request, such as the user's bearer token on the server. */
  readonly headers?: () => Promise<Readonly<Record<string, string>>>;
  readonly fetch?: typeof fetch;
  /** Default 10 s. */
  readonly timeoutMs?: number;
}

export interface RequestOptions<T> {
  readonly body?: unknown;
  /** The 2xx body's schema; without one the body is ignored and the result is undefined. */
  readonly schema?: z.ZodType<T>;
}

export interface ApiClient {
  get<T>(path: string, schema: z.ZodType<T>): Promise<T>;
  request<T>(
    // The methods in use; add one with its first caller.
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    options?: RequestOptions<T>,
  ): Promise<T | undefined>;
}

async function readProblem(response: Response): Promise<Problem | undefined> {
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('json')) return undefined;
  try {
    const parsed = problemSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  /** Sends a request and returns its 2xx response; anything else is an ApiError. */
  async function send(method: string, path: string, body: unknown): Promise<Response> {
    if (!path.startsWith('/') || path.startsWith('//')) {
      throw new Error('An API path starts with a single slash.');
    }
    const base = new URL(options.baseUrl);
    const url = new URL(base.pathname.replace(/\/$/, '') + path, base);
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(options.headers === undefined ? {} : await options.headers()),
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetchImpl(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new ApiError(response.status, await readProblem(response));
    return response;
  }

  async function parse<T>(response: Response, schema: z.ZodType<T>, what: string): Promise<T> {
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success)
      throw new ApiError(502, undefined, `The response of ${what} is malformed.`);
    return parsed.data;
  }

  return {
    async get(path, schema) {
      return parse(await send('GET', path, undefined), schema, `GET ${path}`);
    },
    async request(method, path, requestOptions = {}) {
      const response = await send(method, path, requestOptions.body);
      const { schema } = requestOptions;
      return schema === undefined ? undefined : parse(response, schema, `${method} ${path}`);
    },
  };
}
