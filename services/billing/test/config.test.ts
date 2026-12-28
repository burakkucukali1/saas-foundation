import { describe, expect, it } from 'vitest';
import { serviceConfig } from '../src/config.ts';

// Fictional local values of the right form; no real endpoint or credential.
const BASE = {
  DATABASE_URL: 'postgres://billing_app:placeholder@localhost:5432/billing',
  RABBITMQ_URL: 'amqp://billing:placeholder@localhost:5672',
  OIDC_ISSUER: 'http://localhost:8080/realms/example',
  ACCESS_URL: 'http://localhost:3002',
  WEB_APP_ORIGIN: 'http://localhost:3000/ignored/path',
};

describe('the billing configuration', () => {
  it('has no provider by default, and keeps only the origin of the web app', () => {
    const config = serviceConfig.parse(BASE);
    expect(config.BILLING_PROVIDER).toBe('none');
    expect(config.WEB_APP_ORIGIN).toBe('http://localhost:3000');
  });

  it('takes the fake provider with the URL of its pages, in development and tests only', () => {
    const fake = {
      ...BASE,
      BILLING_PROVIDER: 'fake',
      BILLING_PUBLIC_URL: 'http://localhost:3008',
      NODE_ENV: 'development',
    };
    expect(serviceConfig.safeParse(fake).success).toBe(true);
    expect(serviceConfig.safeParse({ ...fake, NODE_ENV: 'test' }).success).toBe(true);
    expect(serviceConfig.safeParse({ ...fake, BILLING_PUBLIC_URL: undefined }).success).toBe(false);
    for (const NODE_ENV of ['production', 'staging', undefined]) {
      const refused = serviceConfig.safeParse({ ...fake, NODE_ENV });
      expect(refused.success, String(NODE_ENV)).toBe(false);
      expect(refused.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
        'BILLING_PROVIDER',
      ]);
    }
  });

  it('refuses a provider it has no adapter for', () => {
    expect(serviceConfig.safeParse({ ...BASE, BILLING_PROVIDER: 'paypal' }).success).toBe(false);
  });
});
