import { describe, expect, it } from 'vitest';
import { serviceConfig } from '../src/config.ts';

// Fictional values throughout.
const env = {
  DATABASE_URL: 'postgresql://tenancy_app:fictional@127.0.0.1:15432/tenancy',
  OIDC_ISSUER: 'http://localhost:15080/realms/fictional',
  RABBITMQ_URL: 'amqp://tenancy:fictional@127.0.0.1:15672',
  ACCESS_URL: 'http://127.0.0.1:15401',
  ENTITLEMENT_URL: 'http://127.0.0.1:15403',
  SERVICE_CLIENT_SECRET: 'fictional-tenancy-client-secret',
};

describe("the service's own identity in its configuration (docs/adr/0034)", () => {
  it('starts with a generated client secret', () => {
    expect(serviceConfig.parse(env).SERVICE_CLIENT_SECRET).toBe('fictional-tenancy-client-secret');
  });

  it('refuses to start without a client secret, or with one too short to be generated', () => {
    expect(serviceConfig.safeParse({ ...env, SERVICE_CLIENT_SECRET: undefined }).success).toBe(
      false,
    );
    expect(serviceConfig.safeParse({ ...env, SERVICE_CLIENT_SECRET: 'short' }).success).toBe(false);
  });
});
