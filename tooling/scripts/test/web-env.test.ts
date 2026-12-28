import { describe, expect, it } from 'vitest';
import { infraPorts } from '../src/infra/ports.ts';
import { e2eEnv, errorReportingEnv, sentryCheckEnv, webEnv } from '../src/web/web-env.ts';

const context = {
  config: {
    name: 'example-product',
    scope: '@example',
    displayName: 'Example Product',
    portBase: 20000,
  },
  ports: infraPorts(20000),
};
const dotenv = {
  WEB_CLIENT_SECRET: 'fictional-client-secret',
  REDIS_WEB_PASSWORD: 'fictional/pass+word',
  SESSION_ENCRYPTION_KEY: 'fictional-session-key-0123456789abcdef',
  LOCAL_TEST_USER_PASSWORD: 'fictional-user-password',
  GRAFANA_ADMIN_USER: 'fictional-admin',
  GRAFANA_ADMIN_PASSWORD: 'fictional-grafana-password',
  ENTITLEMENT_APP_PASSWORD: 'fictional/entitlement',
};

describe('web app environment', () => {
  it('derives names and ports from the project configuration', () => {
    expect(webEnv(context, dotenv)).toMatchObject({
      PORT: '20000',
      PROJECT_NAME: 'example-product',
      WEB_BASE_URL: 'http://localhost:20000',
      OIDC_ISSUER: 'http://localhost:20080/realms/example-product',
      OIDC_CLIENT_ID: 'web',
      NEXT_TELEMETRY_DISABLED: '1',
    });
  });

  it('takes the secrets from the env file and escapes the Redis password in the URL', () => {
    const env = webEnv(context, dotenv);
    expect(env['OIDC_CLIENT_SECRET']).toBe('fictional-client-secret');
    expect(env['SESSION_ENCRYPTION_KEY']).toBe('fictional-session-key-0123456789abcdef');
    const url = new URL(env['REDIS_URL'] ?? '');
    expect(url.host).toBe('127.0.0.1:20379');
    expect(url.username).toBe('web');
    expect(decodeURIComponent(url.password)).toBe('fictional/pass+word');
  });

  it('does not pass the test user password to the app', () => {
    expect(Object.values(webEnv(context, dotenv))).not.toContain('fictional-user-password');
    expect(e2eEnv(context, dotenv)).toEqual({
      E2E_USER_PASSWORD: 'fictional-user-password',
      E2E_GRAFANA_URL: 'http://127.0.0.1:20300',
      E2E_GRAFANA_USER: 'fictional-admin',
      E2E_GRAFANA_PASSWORD: 'fictional-grafana-password',
      E2E_MAILPIT_URL: 'http://127.0.0.1:20026',
      WEB_TRUST_INCOMING_TRACE: 'true',
    });
    // No service's database password reaches the tests or the app (e2e-operator.ts reads its own).
    for (const env of [webEnv(context, dotenv), e2eEnv(context, dotenv)]) {
      expect(Object.values(env).join('\n')).not.toContain('entitlement');
    }
  });

  it('names missing secrets without values', () => {
    expect(() => webEnv(context, { ...dotenv, SESSION_ENCRYPTION_KEY: '' })).toThrow(
      'lacks SESSION_ENCRYPTION_KEY',
    );
    expect(() => e2eEnv(context, {})).toThrow('LOCAL_TEST_USER_PASSWORD');
  });
});

describe('error reporting environment (docs/adr/0027)', () => {
  it('passes the SENTRY_* values of the env file, and only those', () => {
    expect(
      errorReportingEnv({
        ...dotenv,
        SENTRY_DSN: ' https://fictionalkey@o000000.ingest.example.test/1 ',
        SENTRY_ENVIRONMENT: 'local',
      }),
    ).toEqual({
      SENTRY_DSN: 'https://fictionalkey@o000000.ingest.example.test/1',
      SENTRY_ENVIRONMENT: 'local',
      SENTRY_RELEASE: '',
    });
  });

  it('sets every key, empty, when the env file has none, so the shell cannot turn it on', () => {
    expect(errorReportingEnv(dotenv)).toEqual({
      SENTRY_DSN: '',
      SENTRY_ENVIRONMENT: '',
      SENTRY_RELEASE: '',
    });
  });

  it('gives sentry:check the SENTRY_* values of the env file over those of the shell, and keeps the rest', () => {
    const shell = {
      PATH: '/fictional/bin',
      SENTRY_DSN: 'https://shellkey@o1.ingest.example.test/2',
    };
    expect(sentryCheckEnv(shell, { ...dotenv, SENTRY_ENVIRONMENT: 'local' })).toEqual({
      PATH: '/fictional/bin',
      SENTRY_DSN: '',
      SENTRY_ENVIRONMENT: 'local',
      SENTRY_RELEASE: '',
    });
  });

  it('is not part of the web app environment itself', () => {
    expect(Object.keys(webEnv(context, dotenv)).filter((key) => key.startsWith('SENTRY_'))).toEqual(
      [],
    );
  });
});
