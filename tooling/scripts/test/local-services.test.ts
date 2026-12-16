import { describe, expect, it } from 'vitest';
import { infraPorts } from '../src/infra/ports.ts';
import { E2E_TENANTS, jwtSubject } from '../src/web/e2e-fixtures.ts';
import { LOCAL_SERVICES, localServiceEnv, localServiceUrls } from '../src/web/local-services.ts';

const context = {
  config: { name: 'example-product', scope: '@x', portBase: 15000 },
  ports: infraPorts(15000),
};
const dotenv = {
  TENANCY_APP_PASSWORD: 'fictional/app pass',
  TENANCY_MIGRATOR_PASSWORD: 'fictional-migrator',
  RABBITMQ_TENANCY_PASSWORD: 'fictional-broker',
  ACCESS_APP_PASSWORD: 'fictional-access-app',
  ACCESS_MIGRATOR_PASSWORD: 'fictional-access-migrator',
  RABBITMQ_ACCESS_PASSWORD: 'fictional-access-broker',
};

describe('the local services', () => {
  it('connect each service with its own roles and broker user, on its own port', () => {
    const [tenancy, access] = LOCAL_SERVICES;
    if (tenancy === undefined || access === undefined) throw new Error('two services');
    const env = localServiceEnv(tenancy, context, dotenv);
    expect(env['PORT']).toBe('15400');
    expect(env['HOST']).toBe('127.0.0.1');
    expect(env['DATABASE_URL']).toBe(
      'postgresql://tenancy_app:fictional%2Fapp%20pass@127.0.0.1:15432/tenancy',
    );
    expect(env['MIGRATION_DATABASE_URL']).toContain('tenancy_migrator:fictional-migrator@');
    expect(env['RABBITMQ_URL']).toBe('amqp://tenancy:fictional-broker@127.0.0.1:15672');
    expect(env['OIDC_ISSUER']).toBe('http://localhost:15080/realms/example-product');
    expect(localServiceEnv(access, context, dotenv)['DATABASE_URL']).toContain(
      'access_app:fictional-access-app@127.0.0.1:15432/access',
    );
    expect(localServiceUrls(context)).toEqual({
      TENANCY_URL: 'http://127.0.0.1:15400',
      ACCESS_URL: 'http://127.0.0.1:15401',
    });
  });

  it('names a missing password without its value', () => {
    const [tenancy] = LOCAL_SERVICES;
    if (tenancy === undefined) throw new Error('a service');
    expect(() =>
      localServiceEnv(tenancy, context, { ...dotenv, TENANCY_APP_PASSWORD: '' }),
    ).toThrow('TENANCY_APP_PASSWORD');
  });
});

describe('the e2e fixtures', () => {
  it('give alice two tenants and bob one she must never see', () => {
    expect(E2E_TENANTS.filter((tenant) => tenant.owner === 'alice')).toHaveLength(2);
    expect(E2E_TENANTS.filter((tenant) => tenant.owner === 'bob')).toHaveLength(1);
  });

  it("read the subject of a token's payload", () => {
    const payload = Buffer.from(JSON.stringify({ sub: 'a1b2c3' })).toString('base64url');
    expect(jwtSubject(`header.${payload}.signature`)).toBe('a1b2c3');
    const empty = Buffer.from(JSON.stringify({ aud: 'x' })).toString('base64url');
    expect(() => jwtSubject(`header.${empty}.signature`)).toThrow('no subject');
  });
});
