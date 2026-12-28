import { reportError } from '@workspace/error-reporting/node';
import type { Logger } from '@workspace/logger';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { HttpProblem, PROBLEM_CONTENT_TYPE, toProblem } from './problem.ts';
import {
  getRequestContext,
  HEALTH_PATH_PREFIX,
  reportedTenantId,
  requestContext,
} from './request-context.ts';

/**
 * Reads the body of any content type as its exact bytes (a Buffer in `request.body`), for a route of
 * `rawBodyRoutes`; a body over `limit` (such as `64kb`) is answered 413.
 */
export function rawBody(limit: string): RequestHandler {
  return express.raw({ type: () => true, limit });
}

/** A readiness check resolves when the dependency is usable and rejects (or times out) otherwise. */
export type ReadinessCheck = () => Promise<void>;

export interface HttpAppOptions {
  readonly logger: Logger;
  /** Adds the service's routes. Called after the common middleware, before the error handlers. */
  readonly routes: (app: Express) => void;
  /**
   * Adds routes that read the request body themselves, unparsed: called after the request context
   * and before JSON parsing, such as a webhook whose signature covers the exact bytes. They get the
   * error handlers too. Each must limit the size of what it reads.
   */
  readonly rawBodyRoutes?: (app: Express) => void;
  /** Checks behind GET /health/ready, by name (for example `database`). */
  readonly readiness?: Readonly<Record<string, ReadinessCheck>>;
  /** Maximum JSON body size; 100kb by default. */
  readonly bodyLimit?: string;
  /** Time limit per readiness check in milliseconds; 2000 by default. */
  readonly readinessTimeoutMs?: number;
  /** How long a readiness result is reused, in milliseconds; 1000 by default. */
  readonly readinessCacheMs?: number;
}

async function withTimeout(check: ReadinessCheck, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out after ${String(timeoutMs)} ms`));
    }, timeoutMs);
  });
  try {
    await Promise.race([check(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

interface Readiness {
  readonly ready: boolean;
  readonly checks: Readonly<Record<string, 'ok' | 'failed'>>;
}

/**
 * Runs the readiness checks. Concurrent requests share one run, and a result is reused for
 * `readinessCacheMs`, so the unauthenticated endpoint cannot tie up database connections.
 */
function readinessRunner(options: HttpAppOptions): () => Promise<Readiness> {
  const checks = Object.entries(options.readiness ?? {});
  const timeoutMs = options.readinessTimeoutMs ?? 2000;
  const cacheMs = options.readinessCacheMs ?? 1000;
  let running: Promise<Readiness> | undefined;
  let cached: { readonly result: Readiness; readonly at: number } | undefined;

  async function run(): Promise<Readiness> {
    const results = await Promise.all(
      checks.map(async ([name, check]) => {
        try {
          await withTimeout(check, timeoutMs);
          return [name, 'ok'] as const;
        } catch (error) {
          // Details go to the log only; the response names the failed check.
          options.logger.warn({ err: error, check: name }, 'readiness check failed');
          return [name, 'failed'] as const;
        }
      }),
    );
    return {
      ready: results.every(([, result]) => result === 'ok'),
      checks: Object.fromEntries(results),
    };
  }

  return () => {
    if (cached !== undefined && Date.now() - cached.at < cacheMs) {
      return Promise.resolve(cached.result);
    }
    running ??= run()
      .then((result) => {
        cached = { result, at: Date.now() };
        return result;
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  };
}

function healthRoutes(app: Express, options: HttpAppOptions): void {
  const readiness = readinessRunner(options);

  app.get(`${HEALTH_PATH_PREFIX}live`, (_request, response) => {
    response.json({ status: 'ok' });
  });

  app.get(`${HEALTH_PATH_PREFIX}ready`, async (_request, response) => {
    const { ready, checks } = await readiness();
    response.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'unavailable', checks });
  });
}

function notFound(): never {
  throw new HttpProblem(404);
}

function errorHandler(logger: Logger) {
  return (error: unknown, _request: Request, response: Response, next: NextFunction): void => {
    if (response.headersSent) {
      next(error);
      return;
    }
    const context = getRequestContext();
    const problem = toProblem(error, context?.requestId);
    const requestLogger = context?.logger ?? logger;
    if (problem.status >= 500) {
      requestLogger.error({ err: error }, 'request failed');
      // To Sentry when SENTRY_DSN is set, with only the tenant id and request id (docs/adr/0027).
      reportError(error, { tenantId: reportedTenantId(), requestId: context?.requestId });
    } else
      requestLogger.debug({ status: problem.status, title: problem.title }, 'request rejected');
    response.status(problem.status).type(PROBLEM_CONTENT_TYPE).json(problem);
  };
}

/**
 * Express 5 app with the common behaviour of every service: request ids, request logging, JSON body
 * parsing with a size limit, health endpoints, 404 and problem+json errors. Errors thrown or rejected
 * in routes (also async ones) end up in the error handler.
 */
export function createHttpApp(options: HttpAppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestContext(options.logger));
  options.rawBodyRoutes?.(app);
  app.use(express.json({ limit: options.bodyLimit ?? '100kb', strict: true }));
  healthRoutes(app, options);
  options.routes(app);
  app.use(notFound);
  app.use(errorHandler(options.logger));
  return app;
}
