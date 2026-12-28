import { InvalidTokenError, type AccessTokenVerifier } from '@workspace/auth';
import { AccessUnavailableError, type AccessCheck, type AccessClient } from '@workspace/authz';

/**
 * Accepts the fictional tokens `token-of-<subject>` and `service-token-of-<service>` and refuses
 * everything else as expired; the
 * real verifier is tested in packages/auth against Keycloak.
 */
export const fakeVerifier: AccessTokenVerifier = {
  verify(token) {
    // A service's own token (docs/adr/0034): its client and service account, as Keycloak names them.
    const service = /^service-token-of-([a-z]+)$/.exec(token)?.[1];
    if (service !== undefined) {
      return Promise.resolve({
        subject: `service-account-id-${service}`,
        username: `service-account-${service}-service`,
        clientId: `${service}-service`,
        sessionId: undefined,
        expiresAt: new Date('2026-12-15T12:00:00.000Z'),
      });
    }
    const subject = /^token-of-(.+)$/.exec(token)?.[1];
    if (subject === undefined) return Promise.reject(new InvalidTokenError('expired'));
    return Promise.resolve({
      subject,
      username: undefined,
      clientId: 'web',
      sessionId: undefined,
      expiresAt: new Date('2026-12-15T12:00:00.000Z'),
    });
  },
};

export function bearer(subject: string): { authorization: string } {
  return { authorization: `Bearer token-of-${subject}` };
}

/** The bearer header of a service's own token, such as the operator's (`operator-service`). */
export function serviceBearer(service: string): { authorization: string } {
  return { authorization: `Bearer service-token-of-${service}` };
}

/** The access service's answer for one check; throwing means it gave none. */
export type Policy = (check: AccessCheck) => boolean;

/**
 * Stands in for the access service: answers with `policy` and records every check. The real client
 * is tested in packages/authz, and the access service's decisions in services/access.
 */
export function fakeAccessClient(
  policy: Policy,
): AccessClient & { readonly checks: AccessCheck[] } {
  const checks: AccessCheck[] = [];
  return {
    checks,
    isAllowed(check) {
      checks.push(check);
      try {
        return Promise.resolve(policy(check));
      } catch (error) {
        return Promise.reject(new AccessUnavailableError('fake outage', error));
      }
    },
    forgetSubject: () => undefined,
    forgetTenant: () => undefined,
    forgetAll: () => undefined,
    size: 0,
  };
}
