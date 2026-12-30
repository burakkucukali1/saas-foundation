import { createLogger } from '@workspace/logger';
import * as oidc from 'openid-client';
import { describe, expect, it } from 'vitest';
import { resultMessage } from '../src/app/(app)/_settings/use-two-factor-result.ts';
import {
  twoFactorAddress,
  twoFactorResult,
  withTwoFactorResult,
  type TwoFactorStatus,
} from '../src/lib/two-factor.ts';
import { createAuthService } from '../src/server/auth-service.ts';
import type { PendingLogin, SessionStore } from '../src/server/session-store.ts';

// The way to Keycloak's two-factor pages and back (docs/adr/0053), without Keycloak; with it, in
// e2e/two-factor.spec.ts.

describe('the result of a visit to Keycloak', () => {
  it.each([
    ['setup', 'success', 'set-up'],
    ['setup', 'cancelled', 'setup-cancelled'],
    ['recovery-codes', 'success', 'codes-renewed'],
    ['recovery-codes', 'cancelled', 'codes-cancelled'],
    ['setup', 'error', 'failed'],
    ['recovery-codes', null, 'failed'],
    ['confirm', null, 'confirmed'],
  ] as const)('of %s with the status %s is %s', (action, status, result) => {
    expect(twoFactorResult(action, status)).toBe(result);
  });

  it('is added to the way back, which keeps its own query and fragment', () => {
    expect(withTwoFactorResult('/account/security', 'set-up')).toBe(
      '/account/security?two-factor=set-up',
    );
    expect(withTwoFactorResult('/a?b=1&two-factor=failed#c', 'confirmed')).toBe(
      '/a?b=1&two-factor=confirmed#c',
    );
  });

  it('says only what the state at Keycloak bears out', () => {
    const off: TwoFactorStatus = {
      enabled: false,
      recoveryCodes: undefined,
      signedInRecently: true,
    };
    const appOnly = { ...off, enabled: true };
    const on = { ...appOnly, recoveryCodes: { remaining: 12, total: 12 } };
    expect(resultMessage('set-up', on)).toEqual({ kind: 'success', key: 'setUpDone' });
    // Anyone can write an address: it never claims a protection that is not there.
    expect(resultMessage('set-up', off)).toBeUndefined();
    expect(resultMessage('codes-renewed', appOnly)).toBeUndefined();
    expect(resultMessage('codes-renewed', on)?.key).toBe('codesRenewed');
    expect(resultMessage('setup-cancelled', off)?.key).toBe('cancelled');
    expect(resultMessage('setup-cancelled', appOnly)).toEqual({
      kind: 'warning',
      key: 'setUpWithoutCodes',
    });
    expect(resultMessage('codes-cancelled', on)?.key).toBe('cancelled');
    expect(resultMessage('failed', on)?.kind).toBe('error');
    expect(resultMessage('confirmed', on)).toBeUndefined();
  });
});

describe('the login that starts an action', () => {
  async function started(...args: [string, string?, ('setup' | 'recovery-codes' | 'confirm')?]) {
    const pending: PendingLogin[] = [];
    const store = {
      savePendingLogin: (login: PendingLogin) => {
        pending.push(login);
        return Promise.resolve('login-1');
      },
    } as unknown as SessionStore;
    const auth = createAuthService({
      identityProvider: new oidc.Configuration(
        {
          issuer: 'https://id.example.test/realms/fictional',
          authorization_endpoint: 'https://id.example.test/auth',
        },
        'web',
      ),
      store,
      baseUrl: new URL('https://app.example.test'),
      logger: createLogger({ name: 'web-test', level: 'silent' }),
    });
    const { authorizationUrl } = await auth.startLogin(...args);
    return { query: authorizationUrl.searchParams, pending: pending[0] };
  }

  it.each([
    ['setup', { kc_action: 'CONFIGURE_TOTP', max_age: null }],
    ['recovery-codes', { kc_action: 'CONFIGURE_RECOVERY_AUTHN_CODES', max_age: null }],
    ['confirm', { kc_action: null, max_age: '0' }],
  ] as const)('asks Keycloak for %s, with the usual protections', async (action, expected) => {
    const { query, pending } = await started('/account/security', 'de', action);
    for (const [name, value] of Object.entries(expected)) expect(query.get(name)).toBe(value);
    expect(query.get('ui_locales')).toBe('de');
    expect(query.get('code_challenge_method')).toBe('S256');
    expect(pending).toMatchObject({ action, returnTo: '/account/security' });
  });

  it('is a plain login without one, and never leads to another site', async () => {
    const { query, pending } = await started('//evil.example.test', 'en');
    expect(query.has('kc_action')).toBe(false);
    expect(query.has('max_age')).toBe(false);
    expect(pending).not.toHaveProperty('action');
    expect(pending?.returnTo).toBe('/');
  });

  it('has an address that carries the way back whole', () => {
    expect(twoFactorAddress('setup', '/t/a/settings/security')).toBe(
      '/auth/two-factor?action=setup&returnTo=%2Ft%2Fa%2Fsettings%2Fsecurity',
    );
  });
});
