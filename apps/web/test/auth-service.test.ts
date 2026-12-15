import { createLogger } from '@workspace/logger';
import * as oidc from 'openid-client';
import { describe, expect, it } from 'vitest';
import { createAuthService, SessionBusyError } from '../src/server/auth-service.ts';
import type { SessionData, SessionStore } from '../src/server/session-store.ts';

// A request that finds another request refreshing the same session waits for its result instead
// of refreshing too. The real store and Keycloak are in test-integration/bff.test.ts.

const NOW = 1_800_000_000_000;

function session(accessTokenExpiresAt: number): SessionData {
  return {
    subject: 'user-1',
    username: 'alice',
    idToken: 'fictional-id-token',
    accessToken: `fictional-access-token-${String(accessTokenExpiresAt)}`,
    accessTokenExpiresAt,
    refreshToken: 'fictional-refresh-token',
    refreshTokenExpiresAt: NOW + 30 * 60_000,
    createdAt: NOW - 60_000,
  };
}

const stale = session(NOW - 1_000);
const fresh = session(NOW + 300_000);

/** A store whose lock is always held by someone else; readSession answers from `reads`. */
function busyStore(reads: readonly (SessionData | undefined)[]): SessionStore & { calls: number } {
  const store = {
    calls: 0,
    readSession: () => {
      const value = reads[Math.min(store.calls, reads.length - 1)];
      store.calls += 1;
      return Promise.resolve(value);
    },
    withRefreshLock: () => Promise.resolve({ acquired: false as const }),
  };
  return store as unknown as SessionStore & { calls: number };
}

function service(store: SessionStore) {
  return createAuthService({
    identityProvider: new oidc.Configuration(
      { issuer: 'https://id.example.test/realms/fictional' },
      'web',
    ),
    store,
    baseUrl: new URL('https://app.example.test'),
    logger: createLogger({ name: 'web-test', level: 'silent' }),
    now: () => NOW,
    sleep: () => Promise.resolve(),
  });
}

describe('waiting for a refresh by another request', () => {
  it("returns the other request's refreshed session", async () => {
    const store = busyStore([stale, stale, stale, fresh]);
    await expect(service(store).currentSession('session-1')).resolves.toEqual(fresh);
  });

  it('returns nothing when the session ended meanwhile', async () => {
    const store = busyStore([stale, stale, undefined]);
    await expect(service(store).currentSession('session-1')).resolves.toBeUndefined();
  });

  it('gives up with SessionBusyError when the refresh does not finish in time', async () => {
    const store = busyStore([stale]);
    await expect(service(store).currentSession('session-1')).rejects.toBeInstanceOf(
      SessionBusyError,
    );
    expect(store.calls).toBeGreaterThan(100);
  });
});
