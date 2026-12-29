import { STATUS_CODES } from 'node:http';

/** One validation problem: where (`items.0.name`, empty for the whole body) and what. */
export interface FieldProblem {
  readonly path: string;
  readonly message: string;
}

/** RFC 9457 problem details, plus the request id and validation problems as extension members. */
export interface ProblemDetails {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail?: string;
  /** Which problem of several with this status it is, for programs: `plan-limit` (docs/adr/0049). */
  readonly code?: string;
  readonly requestId?: string;
  readonly errors?: readonly FieldProblem[];
}

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** The shape of a problem's code: lowercase words and hyphens. Clients drop any other. */
export const PROBLEM_CODE = /^[a-z][a-z0-9-]{0,62}$/;

export interface HttpProblemOptions {
  readonly detail?: string;
  /** As PROBLEM_CODE. Part of the API: a client may act on it, so never change one. */
  readonly code?: string;
  readonly errors?: readonly FieldProblem[];
  readonly cause?: unknown;
}

/**
 * Throw from a route to answer with a problem+json response. `detail` and `errors` go to the client:
 * never put secrets, internal state or other tenants' data into them.
 */
export class HttpProblem extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string | undefined;
  readonly code: string | undefined;
  readonly errors: readonly FieldProblem[] | undefined;

  constructor(status: number, options: HttpProblemOptions = {}) {
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new RangeError(`HttpProblem needs an error status (400-599), got ${String(status)}`);
    }
    if (options.code !== undefined && !PROBLEM_CODE.test(options.code)) {
      throw new RangeError('HttpProblem needs a code of lowercase words and hyphens');
    }
    const title = STATUS_CODES[status] ?? 'Error';
    super(options.detail ?? title, { cause: options.cause });
    this.name = 'HttpProblem';
    this.status = status;
    this.title = title;
    this.detail = options.detail;
    this.code = options.code;
    this.errors = options.errors;
  }
}

function isExposedClientError(error: unknown): error is { status: number } {
  if (typeof error !== 'object' || error === null) return false;
  const { status, expose } = error as { status?: unknown; expose?: unknown };
  return typeof status === 'number' && status >= 400 && status < 500 && expose === true;
}

/**
 * Maps any thrown value to the problem sent to the client. Client errors raised by Express or its
 * body parser (malformed JSON, body too large, unsupported charset) keep their status but not their
 * message, which can quote the request body. Everything else is a 500 without details.
 */
export function toProblem(error: unknown, requestId?: string): ProblemDetails {
  const base = requestId === undefined ? {} : { requestId };
  if (error instanceof HttpProblem) {
    return {
      type: 'about:blank',
      title: error.title,
      status: error.status,
      ...(error.detail === undefined ? {} : { detail: error.detail }),
      ...(error.code === undefined ? {} : { code: error.code }),
      ...base,
      ...(error.errors === undefined ? {} : { errors: error.errors }),
    };
  }
  const status = isExposedClientError(error) ? error.status : 500;
  return { type: 'about:blank', title: STATUS_CODES[status] ?? 'Error', status, ...base };
}
