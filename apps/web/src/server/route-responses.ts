import 'server-only';
import { ApiError } from '@workspace/web-core';
import { NextResponse } from 'next/server';
import { NotSignedInError } from './access-token.ts';
import { isSameOrigin, isSameOriginJson } from './request-checks.ts';
import { webRuntime } from './runtime.ts';

// Answers of the backend-for-frontend's JSON routes (src/app/api): problem details without
// internals, and the checks every state-changing request passes.

const NO_STORE = { 'cache-control': 'no-store' } as const;

export function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function problem(status: number, title: string, code?: string): NextResponse {
  return NextResponse.json(
    { title, status, ...(code === undefined ? {} : { code }) },
    { status, headers: { ...NO_STORE, 'content-type': 'application/problem+json' } },
  );
}

/** Whether a state-changing request comes from our own pages (request-checks.ts). */
export async function isOwnJsonRequest(request: Request): Promise<boolean> {
  const { config } = await webRuntime();
  return isSameOriginJson(request.headers, config.baseUrl.origin);
}

/** Whether a DELETE comes from our own pages (request-checks.ts). */
export async function isOwnRequest(request: Request): Promise<boolean> {
  const { config } = await webRuntime();
  return isSameOrigin(request.headers, config.baseUrl.origin);
}

/** An empty success, for a DELETE. */
export function noContent(): NextResponse {
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}

/** Maps a failure of a service call to the browser's answer; logs what is unexpected. */
export async function failure(error: unknown): Promise<NextResponse> {
  if (error instanceof NotSignedInError) return problem(401, 'Not signed in');
  if (error instanceof ApiError) {
    if (error.status === 401) return problem(401, 'Not signed in');
    // The code is part of the service's API, made for its callers; the detail stays here.
    const code = error.problem?.code;
    if (error.status === 403) return problem(403, 'Not allowed', code);
    if (error.status === 404) return problem(404, 'Not found', code);
    if (error.status === 409) return problem(409, 'Conflict', code);
    if (error.status === 422) return problem(422, 'Not accepted', code);
    if (error.status === 429) return problem(429, 'Too many requests', code);
  }
  const { logger } = await webRuntime();
  // The kind of failure only: messages can hold URLs or service details.
  logger.error(
    {
      error: error instanceof Error ? error.name : 'unknown',
      status: error instanceof ApiError ? error.status : undefined,
    },
    'service call failed',
  );
  return problem(502, 'A service is unavailable');
}
