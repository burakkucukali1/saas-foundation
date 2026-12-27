import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { trace } from '@opentelemetry/api';
import type { Logger } from '@workspace/logger';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';

/** Accepted incoming request ids: short, printable, no spaces. Anything else is replaced. */
const VALID_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export interface RequestContext {
  readonly requestId: string;
  /** Logger bound to this request (carries `requestId`, and `tenantId` once it is known). */
  readonly logger: Logger;
}

interface MutableRequestContext {
  readonly requestId: string;
  logger: Logger;
  /**
   * The tenant the request asked for, as the client sent it: not authorized, and so kept internal.
   * Handlers get their tenant from the authorization guard, never from here.
   */
  requestedTenantId?: string;
  /** The tenant once the operation's permission guard has let the request through for it. */
  authorizedTenantId?: string;
}

const storage = new AsyncLocalStorage<MutableRequestContext>();

/** The context of the request being handled, or undefined outside a request. */
export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/**
 * The tenant of the current request for error reports (docs/adr/0027): only once the permission
 * guard has authorized the caller for it, so a caller cannot file errors under another tenant.
 * Not exported from the package.
 */
export function reportedTenantId(): string | undefined {
  return storage.getStore()?.authorizedTenantId;
}

/** Records that the permission guard let the current request through for this tenant. */
export function markTenantAuthorized(tenantId: string): void {
  const context = storage.getStore();
  if (context !== undefined) context.authorizedTenantId = tenantId;
}

/** The span attribute that carries the tenant; logs carry it as `tenantId`. */
export const TENANT_SPAN_ATTRIBUTE = 'tenant.id';

/**
 * Records the tenant a request is about: the request's logger, and so its completion line, carries
 * `tenantId`, and the active span gets `tenant.id`, so logs in Loki and traces in Tempo can be found
 * by tenant (docs/adr/0017). registerOperations calls it with the parsed `tenantId` path parameter,
 * before the authorization check: a refused request is logged under the tenant it asked for, and
 * its status shows the refusal. Never a metric label: one series per tenant would not scale.
 */
export function bindRequestTenant(tenantId: string): void {
  const context = storage.getStore();
  if (context === undefined || context.requestedTenantId === tenantId) return;
  context.requestedTenantId = tenantId;
  context.logger = context.logger.child({ tenantId });
  trace.getActiveSpan()?.setAttribute(TENANT_SPAN_ATTRIBUTE, tenantId);
}

/** The request id to propagate: the incoming one if it is well-formed, otherwise a new UUID. */
export function resolveRequestId(incoming: string | undefined): string {
  return incoming !== undefined && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

/** Health routes live under this prefix; @workspace/telemetry skips tracing for the same prefix. */
export const HEALTH_PATH_PREFIX = '/health/';

/**
 * `request.baseUrl` is the matched string of a mounted router, not its pattern: values of mount
 * parameters (`/tenants/:tenantId`) are put back as `:name`. They are only known to routers created
 * with `mergeParams: true`, which nested routers with parameters must use (docs/adr/0006).
 */
function baseTemplate(request: Request): string {
  const params: Record<string, unknown> = request.params;
  const names = new Map<string, string>();
  for (const [name, value] of Object.entries(params)) {
    if (typeof value === 'string') names.set(encodeURIComponent(value), `:${name}`);
  }
  return request.baseUrl
    .split('/')
    .map((segment) => names.get(segment) ?? segment)
    .join('/');
}

/** The matched route template (`/projects/:id`), or undefined when no route matched. */
function routeTemplate(request: Request): string | undefined {
  const route: unknown = request.route;
  if (typeof route !== 'object' || route === null) return undefined;
  const path: unknown = (route as { path?: unknown }).path;
  return typeof path === 'string' ? `${baseTemplate(request)}${path}` : undefined;
}

/**
 * Sets up the request context: request id (also returned in the response header), a request
 * logger, defensive response headers and one log line per completed request. Bodies, headers and
 * query strings are never logged. The route template is logged rather than the path, because
 * path parameters can carry tokens. Unmatched requests log `route: null` and no path.
 */
export function requestContext(logger: Logger): RequestHandler {
  return (request: Request, response: Response, next: NextFunction): void => {
    const requestId = resolveRequestId(request.get(REQUEST_ID_HEADER));
    const context: MutableRequestContext = { requestId, logger: logger.child({ requestId }) };
    const started = process.hrtime.bigint();

    response.setHeader(REQUEST_ID_HEADER, requestId);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('cache-control', 'no-store');

    response.on('finish', () => {
      const route = routeTemplate(request);
      const entry = {
        method: request.method,
        ...(route === undefined ? { route: null } : { route }),
        status: response.statusCode,
        durationMs: Number(process.hrtime.bigint() - started) / 1e6,
      };
      const requestLogger = context.logger;
      if (request.path.startsWith(HEALTH_PATH_PREFIX)) {
        requestLogger.debug(entry, 'request completed');
      } else if (response.statusCode >= 500) requestLogger.error(entry, 'request completed');
      else requestLogger.info(entry, 'request completed');
    });

    storage.run(context, next);
  };
}
