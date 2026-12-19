import {
  createRemoteJWKSet,
  errors,
  jwtVerify,
  type JWTVerifyGetKey,
  type JWTVerifyOptions,
} from 'jose';
import { z } from 'zod';

// Verification of Keycloak access tokens for services (resource servers). Only RS256: Keycloak's
// default signing algorithm. `none`, HMAC and every other algorithm are refused before any key is
// used, so a token signed with a public key as an HMAC secret cannot pass.

export const ACCEPTED_ALGORITHMS = ['RS256'] as const;

/** Why a token was refused; for logs and metrics only, never for the client. */
export type TokenRejection =
  | 'missing'
  | 'malformed'
  | 'algorithm'
  | 'signature'
  | 'expired'
  | 'not-yet-valid'
  | 'issuer'
  | 'audience'
  | 'claims';

export class InvalidTokenError extends Error {
  readonly reason: TokenRejection;

  constructor(reason: TokenRejection, cause?: unknown) {
    super(`Access token refused: ${reason}`, { cause });
    this.name = 'InvalidTokenError';
    this.reason = reason;
  }
}

/**
 * The token could not be checked: the issuer's keys (JWKS) could not be fetched or were invalid.
 * Not the caller's fault, so not a 401: services answer 503.
 */
export class KeysUnavailableError extends Error {
  constructor(cause: unknown) {
    super('Access token keys unavailable', { cause });
    this.name = 'KeysUnavailableError';
  }
}

/** The authenticated caller, from the verified token's claims. */
export interface Principal {
  /** Keycloak's user id (`sub`), stable across renames. */
  readonly subject: string;
  readonly username: string | undefined;
  /** The client the token was issued to (`azp`). */
  readonly clientId: string;
  /** The Keycloak session (`sid`), when the token belongs to one. */
  readonly sessionId: string | undefined;
  readonly expiresAt: Date;
  /**
   * The user's email address, only when Keycloak marks it verified (`email_verified`). Absent
   * otherwise, and when the token has no such claim; a malformed address counts as absent.
   */
  readonly email?: string;
}

const claimsSchema = z.object({
  sub: z.string().min(1),
  azp: z.string().min(1),
  exp: z.number().int(),
  preferred_username: z.string().optional(),
  sid: z.string().optional(),
  typ: z.literal('Bearer'),
  email: z.unknown().optional(),
  email_verified: z.unknown().optional(),
});

const verifiedEmail = z.email().max(254);

/** The address when it is verified and well formed; nothing otherwise. */
function emailOf(claims: { email?: unknown; email_verified?: unknown }): string | undefined {
  if (claims.email_verified !== true) return undefined;
  const email = verifiedEmail.safeParse(claims.email);
  return email.success ? email.data : undefined;
}

export interface AccessTokenVerifierOptions {
  /** `<keycloak>/realms/<realm>`; tokens must carry exactly this `iss`. */
  readonly issuer: string;
  /** The audience every accepted token must contain (`aud`), for example `api`. */
  readonly audience: string;
  /** Keys to verify with; the realm's JWKS endpoint by default (fetched and cached by jose). */
  readonly keys?: JWTVerifyGetKey;
  /** Allowed clock skew in seconds; 0 by default (Keycloak and services share NTP time). */
  readonly clockToleranceSeconds?: number;
  /** The time to verify at; now by default. For tests. */
  readonly now?: () => Date;
}

export interface AccessTokenVerifier {
  /** Returns the caller, or throws InvalidTokenError (or KeysUnavailableError). */
  verify(token: string): Promise<Principal>;
}

function rejection(error: unknown): TokenRejection {
  if (error instanceof errors.JWTExpired) return 'expired';
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.claim === 'iss') return 'issuer';
    if (error.claim === 'aud') return 'audience';
    // A missing exp or iat is a malformed token, not one that is not valid yet.
    if (error.reason === 'missing') return 'claims';
    if (error.claim === 'nbf' || error.claim === 'iat') return 'not-yet-valid';
    return 'claims';
  }
  if (error instanceof errors.JOSEAlgNotAllowed || error instanceof errors.JOSENotSupported) {
    return 'algorithm';
  }
  if (
    error instanceof errors.JWSSignatureVerificationFailed ||
    error instanceof errors.JWKSNoMatchingKey ||
    error instanceof errors.JWKSMultipleMatchingKeys
  ) {
    return 'signature';
  }
  return 'malformed';
}

export function createAccessTokenVerifier(
  options: AccessTokenVerifierOptions,
): AccessTokenVerifier {
  const keys =
    options.keys ?? createRemoteJWKSet(new URL(`${options.issuer}/protocol/openid-connect/certs`));
  return {
    async verify(token) {
      if (token === '') throw new InvalidTokenError('missing');
      const verifyOptions: JWTVerifyOptions = {
        algorithms: [...ACCEPTED_ALGORITHMS],
        issuer: options.issuer,
        audience: options.audience,
        requiredClaims: ['exp', 'iat', 'sub'],
        clockTolerance: options.clockToleranceSeconds ?? 0,
        ...(options.now === undefined ? {} : { currentDate: options.now() }),
      };
      let payload: unknown;
      try {
        ({ payload } = await jwtVerify(token, keys, verifyOptions));
      } catch (error) {
        // jose reports a failed key fetch as JWKSTimeout or JWKSInvalid, network errors as they are.
        if (
          error instanceof errors.JWKSTimeout ||
          error instanceof errors.JWKSInvalid ||
          !(error instanceof errors.JOSEError)
        ) {
          throw new KeysUnavailableError(error);
        }
        throw new InvalidTokenError(rejection(error), error);
      }
      const claims = claimsSchema.safeParse(payload);
      if (!claims.success) throw new InvalidTokenError('claims', claims.error);
      const email = emailOf(claims.data);
      return {
        subject: claims.data.sub,
        username: claims.data.preferred_username,
        clientId: claims.data.azp,
        sessionId: claims.data.sid,
        expiresAt: new Date(claims.data.exp * 1000),
        ...(email === undefined ? {} : { email }),
      };
    },
  };
}
