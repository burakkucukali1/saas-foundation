import { describe, expect, it } from 'vitest';
import { serviceConfig } from '../src/config.ts';

// Fictional values throughout.
const env = {
  DATABASE_URL: 'postgresql://tenancy_app:fictional@127.0.0.1:15432/tenancy',
  OIDC_ISSUER: 'http://localhost:15080/realms/fictional',
  RABBITMQ_URL: 'amqp://tenancy:fictional@127.0.0.1:15672',
  ACCESS_URL: 'http://127.0.0.1:15401',
  ENTITLEMENT_URL: 'http://127.0.0.1:15403',
  NOTIFICATION_URL: 'http://127.0.0.1:15405',
  INVITATION_URL: 'http://localhost:15000/invitations/accept',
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

describe('the directory client in the configuration (docs/adr/0052)', () => {
  it('is optional, so a deployment without it keeps starting; a short secret is refused', () => {
    expect(serviceConfig.parse(env).DIRECTORY_CLIENT_SECRET).toBeUndefined();
    const secret = 'fictional-directory-client-secret';
    expect(
      serviceConfig.parse({ ...env, DIRECTORY_CLIENT_SECRET: secret }).DIRECTORY_CLIENT_SECRET,
    ).toBe(secret);
    expect(serviceConfig.safeParse({ ...env, DIRECTORY_CLIENT_SECRET: 'short' }).success).toBe(
      false,
    );
  });
});

describe("the invitation link's page in the configuration (docs/adr/0035)", () => {
  it('takes https, and http on this machine only', () => {
    for (const url of [
      'https://app.example.test/invitations/accept',
      'http://localhost:15000/invitations/accept',
      'http://127.0.0.1:15000/invitations/accept',
    ]) {
      expect(serviceConfig.safeParse({ ...env, INVITATION_URL: url }).success, url).toBe(true);
    }
  });

  it.each([
    ['plain http elsewhere', 'http://app.example.test/invitations/accept'],
    ['a query of its own', 'https://app.example.test/invitations/accept?token=x'],
    ['a fragment', 'https://app.example.test/invitations/accept#x'],
    ['another scheme', 'javascript:alert(1)'],
    ['credentials', 'https://user:fictional@app.example.test/invitations/accept'],
  ])('refuses %s, as the link carries the secret', (_case, url) => {
    expect(serviceConfig.safeParse({ ...env, INVITATION_URL: url }).success).toBe(false);
  });

  it('needs the notification service, which sends the emails', () => {
    expect(serviceConfig.safeParse({ ...env, NOTIFICATION_URL: undefined }).success).toBe(false);
  });
});

describe("self-service's wait for the owner in the configuration (docs/adr/0039)", () => {
  it('waits 15 s by default, and at most 20 s, within what the web app waits', () => {
    expect(serviceConfig.parse(env).OWNER_CONFIRMATION_TIMEOUT_MS).toBe(15_000);
    const wait = (value: string) =>
      serviceConfig.safeParse({ ...env, OWNER_CONFIRMATION_TIMEOUT_MS: value }).success;
    expect(wait('20000')).toBe(true);
    expect(wait('20001')).toBe(false);
  });

  it('lets a tenant make 20 invitations a day by default, and no fewer than one', () => {
    expect(serviceConfig.parse(env).INVITATIONS_PER_DAY).toBe(20);
    expect(serviceConfig.safeParse({ ...env, INVITATIONS_PER_DAY: '0' }).success).toBe(false);
  });
});
