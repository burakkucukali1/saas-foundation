import type { Logger } from '@workspace/logger';
import { HttpProblem } from '@workspace/http';
import type { RequestHandler, Response } from 'express';
import {
  InvalidTokenError,
  KeysUnavailableError,
  type AccessTokenVerifier,
  type Principal,
} from './verify.ts';

const PRINCIPAL = Symbol('principal');

interface WithPrincipal {
  [PRINCIPAL]?: Principal;
}

/**
 * `Authorization: Bearer <token>` (RFC 6750; the scheme name is case-insensitive, RFC 9110);
 * undefined for any other form.
 */
export function bearerToken(header: string | undefined): string | undefined {
  const match = /^[Bb][Ee][Aa][Rr][Ee][Rr] ([A-Za-z0-9\-._~+/]+=*)$/.exec(header ?? '');
  return match?.[1];
}

/**
 * Requires a valid access token on every request it guards: deny by default. A missing or invalid
 * token answers 401 with `WWW-Authenticate: Bearer` and no detail about why; the reason is logged.
 * When the issuer's keys cannot be fetched, it answers 503: the caller may retry.
 */
export function requireAuthentication(
  verifier: AccessTokenVerifier,
  logger: Pick<Logger, 'info' | 'error'>,
): RequestHandler {
  return async (request, response, next) => {
    const token = bearerToken(request.get('authorization'));
    try {
      if (token === undefined) throw new InvalidTokenError('missing');
      (response.locals as WithPrincipal)[PRINCIPAL] = await verifier.verify(token);
      next();
    } catch (error) {
      if (error instanceof KeysUnavailableError) {
        logger.error(
          { error: error.cause instanceof Error ? error.cause.name : 'unknown' },
          'access token keys unavailable',
        );
        next(new HttpProblem(503));
        return;
      }
      if (!(error instanceof InvalidTokenError)) throw error;
      logger.info({ reason: error.reason }, 'access token refused');
      response.set(
        'WWW-Authenticate',
        token === undefined ? 'Bearer' : 'Bearer error="invalid_token"',
      );
      next(new HttpProblem(401));
    }
  };
}

/** The caller of a request that requireAuthentication let through. */
export function principalOf(response: Response): Principal {
  const principal = (response.locals as WithPrincipal)[PRINCIPAL];
  if (principal === undefined) {
    throw new Error('principalOf() on a route without requireAuthentication');
  }
  return principal;
}
