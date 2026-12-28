import { InvalidTokenError, type AccessTokenVerifier } from '@workspace/auth';

/**
 * Accepts the fictional tokens `token-of-<subject>` (a user's, through the web client) and
 * `service-token-of-<service>` (a service's own, as Keycloak issues it to the client
 * `<service>-service`, docs/adr/0034), and refuses everything else as expired; the real verifier
 * is tested in packages/auth against Keycloak.
 */
export const fakeVerifier: AccessTokenVerifier = {
  verify(token) {
    const service = /^service-token-of-(.+)$/.exec(token)?.[1];
    if (service !== undefined) {
      return Promise.resolve({
        subject: `service-account-subject-${service}`,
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

export function serviceBearer(service: string): { authorization: string } {
  return { authorization: `Bearer service-token-of-${service}` };
}
