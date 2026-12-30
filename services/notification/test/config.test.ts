import { describe, expect, it } from 'vitest';
import { emailProvider, serviceConfig } from '../src/config.ts';

// Fictional values only; nothing here reaches a server.
const base = {
  DATABASE_URL: 'postgres://notification_app:placeholder@db:5432/notification',
  RABBITMQ_URL: 'amqp://notification:placeholder@broker:5672',
  OIDC_ISSUER: 'https://keycloak.example.test/realms/example',
  ACCESS_URL: 'http://access:3000',
  SERVICE_CLIENT_SECRET: 'fictional-notification-client-secret',
  SMTP_URL: 'smtp://mail.example.test:587',
  EMAIL_FROM: 'notifications@example.test',
};

describe('serviceConfig', () => {
  it('requires TLS on the mail connection unless told otherwise', () => {
    expect(serviceConfig.parse(base).SMTP_REQUIRE_TLS).toBe(true);
    expect(serviceConfig.parse({ ...base, SMTP_REQUIRE_TLS: 'false' }).SMTP_REQUIRE_TLS).toBe(
      false,
    );
  });

  it('refuses a login in the mail URL without TLS', () => {
    const withLogin = { ...base, SMTP_URL: 'smtp://user:placeholder@mail.example.test:587' };
    expect(serviceConfig.safeParse(withLogin).success).toBe(true);
    const passwordOnly = { ...base, SMTP_URL: 'smtp://:placeholder@mail.example.test:587' };
    expect(serviceConfig.safeParse({ ...passwordOnly, SMTP_REQUIRE_TLS: 'false' }).success).toBe(
      false,
    );
    expect(serviceConfig.safeParse({ ...withLogin, SMTP_REQUIRE_TLS: 'false' }).success).toBe(
      false,
    );
  });

  it.each([
    ['options in the query', 'smtp://mail.example.test:587?tls.rejectUnauthorized=false'],
    ['a fragment', 'smtp://mail.example.test:587#x'],
    ['another protocol', 'http://mail.example.test'],
  ])('refuses a mail URL with %s', (_case, url) => {
    expect(serviceConfig.safeParse({ ...base, SMTP_URL: url }).success).toBe(false);
  });

  it('needs the sender address: no default from a domain nobody owns', () => {
    const withoutSender: Record<string, string> = { ...base };
    delete withoutSender['EMAIL_FROM'];
    expect(serviceConfig.safeParse(withoutSender).success).toBe(false);
  });

  it('refuses a TLS flag other than true or false', () => {
    expect(serviceConfig.safeParse({ ...base, SMTP_REQUIRE_TLS: 'no' }).success).toBe(false);
  });

  it('chooses Resend only when its key is set, and SMTP otherwise', () => {
    const smtp = {
      name: 'smtp',
      url: 'smtp://mail.example.test:587',
      requireTls: true,
    };
    expect(emailProvider(serviceConfig.parse(base))).toEqual(smtp);
    // As a deployment passes a variable it leaves empty.
    expect(emailProvider(serviceConfig.parse({ ...base, RESEND_API_KEY: '' }))).toEqual(smtp);
    expect(emailProvider(serviceConfig.parse({ ...base, RESEND_API_KEY: 'fictional' }))).toEqual({
      name: 'resend',
      apiKey: 'fictional',
    });
  });

  it('needs a mail server only without a Resend key', () => {
    const withoutServer: Record<string, string> = { ...base };
    delete withoutServer['SMTP_URL'];
    expect(serviceConfig.safeParse(withoutServer).success).toBe(false);
    expect(serviceConfig.safeParse({ ...withoutServer, RESEND_API_KEY: '' }).success).toBe(false);
    expect(serviceConfig.safeParse({ ...withoutServer, RESEND_API_KEY: 'x' }).success).toBe(true);
  });

  it('refuses a product name that could start a mail header', () => {
    const name = 'Example\r\nBcc: x@example.test';
    expect(serviceConfig.safeParse({ ...base, EMAIL_PRODUCT_NAME: name }).success).toBe(false);
  });
});
