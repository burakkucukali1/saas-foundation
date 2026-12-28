import { describe, expect, it } from 'vitest';
import { readProxyConfig, readWebConfig } from '../src/server/config.ts';

const valid = {
  PROJECT_NAME: 'example-product',
  WEB_BASE_URL: 'http://localhost:15000',
  OIDC_ISSUER: 'http://localhost:15080/realms/example-product',
  OIDC_CLIENT_ID: 'web',
  OIDC_CLIENT_SECRET: 'fictional-client-secret',
  REDIS_URL: 'redis://web:fictional@127.0.0.1:15379',
  SESSION_ENCRYPTION_KEY: 'fictional-session-secret-0123456789abcdef',
  TENANCY_URL: 'http://127.0.0.1:15400',
  ENTITLEMENT_URL: 'http://127.0.0.1:15403',
  AUDIT_URL: 'http://127.0.0.1:15404',
  NOTIFICATION_URL: 'http://127.0.0.1:15405',
  BILLING_URL: 'http://127.0.0.1:15406',
  ACCESS_URL: 'http://127.0.0.1:15401',
};

describe('web app configuration', () => {
  it('reads a complete environment', () => {
    const config = readWebConfig(valid);
    expect(config.projectName).toBe('example-product');
    expect(config.baseUrl.origin).toBe('http://localhost:15000');
    expect(config.issuer.href).toBe('http://localhost:15080/realms/example-product');
    expect(config.tenancyUrl.origin).toBe('http://127.0.0.1:15400');
    expect(config.entitlementUrl.origin).toBe('http://127.0.0.1:15403');
    expect(config.auditUrl.origin).toBe('http://127.0.0.1:15404');
    expect(config.notificationUrl.origin).toBe('http://127.0.0.1:15405');
    expect(config.billingUrl.origin).toBe('http://127.0.0.1:15406');
    expect(config.accessUrl.origin).toBe('http://127.0.0.1:15401');
  });

  it.each([
    'TENANCY_URL',
    'ACCESS_URL',
    'ENTITLEMENT_URL',
    'AUDIT_URL',
    'NOTIFICATION_URL',
    'BILLING_URL',
  ])('requires %s', (key) => {
    const rest = Object.fromEntries(Object.entries(valid).filter(([name]) => name !== key));
    expect(() => readWebConfig(rest)).toThrow(key);
    expect(() => readWebConfig({ ...valid, [key]: 'ftp://service.internal' })).toThrow(key);
  });

  it.each(['ftp://tenancy.internal', 'http://tenancy.internal/v1', 'not a url'])(
    'refuses a service URL that is not an http(s) origin: %s',
    (value) => {
      expect(() => readWebConfig({ ...valid, TENANCY_URL: value })).toThrow('TENANCY_URL');
    },
  );

  it('accepts https anywhere', () => {
    const config = readWebConfig({
      ...valid,
      WEB_BASE_URL: 'https://app.example.test',
      OIDC_ISSUER: 'https://id.example.test/realms/x',
    });
    expect(config.baseUrl.protocol).toBe('https:');
  });

  it.each([
    ['WEB_BASE_URL', 'http://app.example.test'],
    ['OIDC_ISSUER', 'http://id.example.test/realms/x'],
  ])('refuses plain http for %s off this machine', (name, value) => {
    expect(() => readWebConfig({ ...valid, [name]: value })).toThrow(name);
  });

  it.each(['http://localhost:15000/app', 'http://localhost:15000/?x=1'])(
    'refuses a base URL with a path or query: %s',
    (value) => {
      expect(() => readWebConfig({ ...valid, WEB_BASE_URL: value })).toThrow('WEB_BASE_URL');
    },
  );

  it('refuses a short session key and a bad project name', () => {
    expect(() => readWebConfig({ ...valid, SESSION_ENCRYPTION_KEY: 'short' })).toThrow(
      'SESSION_ENCRYPTION_KEY',
    );
    expect(() => readWebConfig({ ...valid, PROJECT_NAME: 'Bad Name' })).toThrow('PROJECT_NAME');
    expect(() => readWebConfig({ ...valid, REDIS_URL: 'http://127.0.0.1:6379' })).toThrow(
      'REDIS_URL',
    );
  });

  it('names missing variables without printing any value', () => {
    let message = '';
    try {
      readWebConfig({
        ...valid,
        OIDC_CLIENT_SECRET: 'too-short',
        SESSION_ENCRYPTION_KEY: undefined,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toContain('OIDC_CLIENT_SECRET');
    expect(message).toContain('SESSION_ENCRYPTION_KEY');
    expect(message).not.toContain('too-short');
    expect(message).not.toContain('fictional');
  });
});

describe('proxy configuration', () => {
  it('needs only the project name, the base URL and the issuer, no secrets', () => {
    const config = readProxyConfig({
      PROJECT_NAME: 'example-product',
      WEB_BASE_URL: 'http://localhost:15000',
      OIDC_ISSUER: 'http://localhost:15080/realms/example-product',
    });
    expect(config.issuer.origin).toBe('http://localhost:15080');
    expect(config.projectName).toBe('example-product');
    expect(config.baseUrl.origin).toBe('http://localhost:15000');
  });

  it("gives Sentry's origin when SENTRY_DSN is set, and none without it", () => {
    const base = {
      PROJECT_NAME: 'example-product',
      WEB_BASE_URL: 'http://localhost:15000',
      OIDC_ISSUER: 'http://localhost:15080/realms/example-product',
    };
    expect(readProxyConfig(base).errorReportingOrigin).toBeUndefined();
    expect(readProxyConfig({ ...base, SENTRY_DSN: '' }).errorReportingOrigin).toBeUndefined();
    expect(
      readProxyConfig({
        ...base,
        SENTRY_DSN: 'https://fictionalkey@o000000.ingest.example.test/4500000000000000',
      }).errorReportingOrigin,
    ).toBe('https://o000000.ingest.example.test');
  });

  it('refuses a missing project name instead of guessing a cookie name', () => {
    expect(() =>
      readProxyConfig({
        WEB_BASE_URL: 'http://localhost:15000',
        OIDC_ISSUER: 'http://localhost:15080/realms/example-product',
      }),
    ).toThrow('PROJECT_NAME');
  });
});
