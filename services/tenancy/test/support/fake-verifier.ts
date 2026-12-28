import { InvalidTokenError, type AccessTokenVerifier } from '@workspace/auth';

/**
 * Accepts the fictional tokens `token-of-<subject>` and refuses everything else as expired; the
 * real verifier is tested in packages/auth against Keycloak. A user's verified address is
 * `<subject>@example.test`, except for subjects starting with `unverified-`, who have none.
 */
export const fakeVerifier: AccessTokenVerifier = {
  verify(token) {
    const subject = /^token-of-(.+)$/.exec(token)?.[1];
    if (subject === undefined) return Promise.reject(new InvalidTokenError('expired'));
    return Promise.resolve({
      subject,
      username: undefined,
      clientId: 'web',
      sessionId: undefined,
      expiresAt: new Date('2026-12-15T12:00:00.000Z'),
      ...(subject.startsWith('unverified-') ? {} : { email: `${subject}@example.test` }),
    });
  },
};

export function bearer(subject: string): { authorization: string } {
  return { authorization: `Bearer token-of-${subject}` };
}
