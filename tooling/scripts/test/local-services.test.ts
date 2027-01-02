import { describe, expect, it } from 'vitest';
import { infraPorts } from '../src/infra/ports.ts';
import {
  CREATE_USER_SCRIPT,
  E2E_TENANTS,
  jwtSubject,
  provisionedTenantId,
  signupUserInput,
} from '../src/web/e2e-fixtures.ts';
import {
  LOCAL_SERVICES,
  localMigrationEnv,
  localServiceEnv,
  localServiceUrls,
  localTelemetryEnv,
  SERVICE_ARGS,
} from '../src/web/local-services.ts';

const context = {
  config: { name: 'example-product', scope: '@x', displayName: 'Example Product', portBase: 15000 },
  ports: infraPorts(15000),
};
const dotenv = {
  TENANCY_APP_PASSWORD: 'fictional/app pass',
  TENANCY_MIGRATOR_PASSWORD: 'fictional-migrator',
  RABBITMQ_TENANCY_PASSWORD: 'fictional-broker',
  TENANCY_CLIENT_SECRET: 'fictional-tenancy-client-secret',
  DIRECTORY_CLIENT_SECRET: 'fictional-directory-client-secret',
  ACCESS_APP_PASSWORD: 'fictional-access-app',
  ACCESS_MIGRATOR_PASSWORD: 'fictional-access-migrator',
  RABBITMQ_ACCESS_PASSWORD: 'fictional-access-broker',
};

describe('the local services', () => {
  it('start access before tenancy, whose events say who is a member (docs/adr/0057)', () => {
    expect(LOCAL_SERVICES.map(({ name }) => name).slice(0, 2)).toEqual(['access', 'tenancy']);
  });

  it.each(['TENANCY_CLIENT_SECRET', 'DIRECTORY_CLIENT_SECRET'])(
    "stops tenancy's start with a hint when .env lacks %s",
    (missing) => {
      const tenancy = LOCAL_SERVICES.find(({ name }) => name === 'tenancy');
      if (tenancy === undefined) throw new Error('tenancy is a local service');
      const without = Object.fromEntries(Object.entries(dotenv).filter(([key]) => key !== missing));
      expect(() => localServiceEnv(tenancy, context, without)).toThrow(
        `.env lacks ${missing}. Run \`pnpm env:init\` first.`,
      );
    },
  );

  it('connect each service with its own roles and broker user, on its own port', () => {
    const tenancy = LOCAL_SERVICES.find(({ name }) => name === 'tenancy');
    const access = LOCAL_SERVICES.find(({ name }) => name === 'access');
    if (tenancy === undefined || access === undefined) throw new Error('two services');
    const env = localServiceEnv(tenancy, context, dotenv);
    expect(env['PORT']).toBe('15400');
    expect(env['HOST']).toBe('127.0.0.1');
    expect(env['DATABASE_URL']).toBe(
      'postgresql://tenancy_app:fictional%2Fapp%20pass@127.0.0.1:15432/tenancy',
    );
    expect(env['RABBITMQ_URL']).toBe('amqp://tenancy:fictional-broker@127.0.0.1:15672');
    expect(env['OIDC_ISSUER']).toBe('http://localhost:15080/realms/example-product');
    expect(env['OTEL_SERVICE_NAME']).toBe('tenancy');
    // The project's name is the namespace of every service (docs/adr/0032), and of the web app.
    expect(env['OTEL_RESOURCE_ATTRIBUTES']).toBe('service.namespace=example-product');
    expect(localTelemetryEnv('web', context)).toMatchObject({
      OTEL_SERVICE_NAME: 'web',
      OTEL_RESOURCE_ATTRIBUTES: 'service.namespace=example-product',
    });
    expect(env['OTEL_EXPORTER_OTLP_ENDPOINT']).toBe('http://127.0.0.1:15318');
    expect(env['OTEL_METRIC_EXPORT_INTERVAL']).toBe('15000');
    expect(env['LOG_LEVEL']).toBe('info');
    // Inviting a member asks the entitlement service for the plan's limit, and the access service
    // decides each member operation (docs/adr/0024).
    expect(env['ENTITLEMENT_URL']).toBe('http://127.0.0.1:15403');
    expect(env['ACCESS_URL']).toBe('http://127.0.0.1:15401');
    // The notification service sends the invitation, whose link opens the web app (docs/adr/0035).
    expect(env['NOTIFICATION_URL']).toBe('http://127.0.0.1:15405');
    expect(env['INVITATION_URL']).toBe('http://localhost:15000/invitations/accept');
    // Local runs keep their tenants, so a day's invitations add up over many runs (docs/adr/0039).
    expect(env['INVITATIONS_PER_DAY']).toBe('10000');
    // Through Resend the invitations are real, so the product's own limit holds (docs/adr/0048).
    const real = { RESEND_API_KEY: 'fictional', RESEND_EMAIL_FROM: 'mail@example.test' };
    expect(
      localServiceEnv(tenancy, context, { ...dotenv, ...real })['INVITATIONS_PER_DAY'],
    ).toBeUndefined();
    // Tenancy's own identity reserves a member's removal (docs/adr/0034); no other service has one.
    expect(env['SERVICE_CLIENT_SECRET']).toBe('fictional-tenancy-client-secret');
    expect(localServiceEnv(access, context, dotenv)['SERVICE_CLIENT_SECRET']).toBeUndefined();
    expect(localServiceEnv(access, context, dotenv)['ENTITLEMENT_URL']).toBeUndefined();
    expect(localServiceEnv(access, context, dotenv)['OTEL_SERVICE_NAME']).toBe('access');
    expect(localServiceEnv(access, context, dotenv)['DATABASE_URL']).toContain(
      'access_app:fictional-access-app@127.0.0.1:15432/access',
    );
    const entitlement = LOCAL_SERVICES.find(({ name }) => name === 'entitlement');
    if (entitlement === undefined) throw new Error('the entitlement service is a local service');
    const entitlementEnv = localServiceEnv(entitlement, context, {
      ENTITLEMENT_APP_PASSWORD: 'fictional-entitlement-app',
      RABBITMQ_ENTITLEMENT_PASSWORD: 'fictional-entitlement-broker',
    });
    expect(entitlementEnv['PORT']).toBe('15403');
    expect(entitlementEnv['DATABASE_URL']).toBe(
      'postgresql://entitlement_app:fictional-entitlement-app@127.0.0.1:15432/entitlement',
    );
    expect(entitlementEnv['RABBITMQ_URL']).toBe(
      'amqp://entitlement:fictional-entitlement-broker@127.0.0.1:15672',
    );
    const audit = LOCAL_SERVICES.find(({ name }) => name === 'audit');
    if (audit === undefined) throw new Error('the audit service is a local service');
    const auditEnv = localServiceEnv(audit, context, {
      AUDIT_APP_PASSWORD: 'fictional-audit-app',
      RABBITMQ_AUDIT_PASSWORD: 'fictional-audit-broker',
    });
    expect(auditEnv['PORT']).toBe('15404');
    expect(auditEnv['DATABASE_URL']).toBe(
      'postgresql://audit_app:fictional-audit-app@127.0.0.1:15432/audit',
    );
    expect(auditEnv['RABBITMQ_URL']).toBe('amqp://audit:fictional-audit-broker@127.0.0.1:15672');
    expect(auditEnv['SMTP_URL']).toBeUndefined();
    const notification = LOCAL_SERVICES.find(({ name }) => name === 'notification');
    if (notification === undefined) throw new Error('the notification service is a local service');
    const notificationEnv = localServiceEnv(notification, context, {
      NOTIFICATION_APP_PASSWORD: 'fictional-notification-app',
      RABBITMQ_NOTIFICATION_PASSWORD: 'fictional-notification-broker',
      NOTIFICATION_CLIENT_SECRET: 'fictional-notification-client-secret',
      NOTIFIER_CLIENT_SECRET: 'fictional-notifier-client-secret',
      UNSUBSCRIBE_SECRET: 'fictional-unsubscribe-secret',
    });
    // Another one at the access service, and the links in its emails (docs/adr/0069).
    expect(notificationEnv['NOTIFIER_CLIENT_SECRET']).toBe('fictional-notifier-client-secret');
    expect(notificationEnv['UNSUBSCRIBE_SECRET']).toBe('fictional-unsubscribe-secret');
    expect(notificationEnv['WEB_APP_ORIGIN']).toBe('http://localhost:15000');
    // Its own identity at Keycloak, for password reset emails (docs/adr/0050).
    expect(notificationEnv['SERVICE_CLIENT_SECRET']).toBe('fictional-notification-client-secret');
    expect(notificationEnv['PORT']).toBe('15405');
    expect(notificationEnv['DATABASE_URL']).toBe(
      'postgresql://notification_app:fictional-notification-app@127.0.0.1:15432/notification',
    );
    // Its emails go to the local Mailpit, without a login.
    expect(notificationEnv['SMTP_URL']).toBe('smtp://127.0.0.1:15025');
    expect(notificationEnv['SMTP_REQUIRE_TLS']).toBe('false');
    expect(notificationEnv['EMAIL_FROM']).toBe('notifications@example.test');
    // Billing runs with the fake provider and serves its hosted pages itself; they send the
    // browser back to the web app (docs/adr/0037).
    const billing = LOCAL_SERVICES.find(({ name }) => name === 'billing');
    if (billing === undefined) throw new Error('the billing service is a local service');
    const billingEnv = localServiceEnv(billing, context, {
      BILLING_APP_PASSWORD: 'fictional-billing-app',
      RABBITMQ_BILLING_PASSWORD: 'fictional-billing-broker',
    });
    expect(billingEnv['PORT']).toBe('15406');
    expect(billingEnv['BILLING_PROVIDER']).toBe('fake');
    expect(billingEnv['NODE_ENV']).toBe('development');
    expect(billingEnv['BILLING_PUBLIC_URL']).toBe('http://127.0.0.1:15406');
    expect(billingEnv['WEB_APP_ORIGIN']).toBe('http://localhost:15000');
    expect(localServiceUrls(context)).toEqual({
      TENANCY_URL: 'http://127.0.0.1:15400',
      ENTITLEMENT_URL: 'http://127.0.0.1:15403',
      AUDIT_URL: 'http://127.0.0.1:15404',
      NOTIFICATION_URL: 'http://127.0.0.1:15405',
      BILLING_URL: 'http://127.0.0.1:15406',
      ACCESS_URL: 'http://127.0.0.1:15401',
    });
  });

  it('give every service the access service to ask for decisions', () => {
    for (const service of LOCAL_SERVICES) {
      expect(
        localServiceEnv(service, context, {
          [`${service.name.toUpperCase()}_APP_PASSWORD`]: 'x',
          [`RABBITMQ_${service.name.toUpperCase()}_PASSWORD`]: 'x',
          ...Object.fromEntries((service.requires ?? []).map((key) => [key, 'x'])),
        })['ACCESS_URL'],
      ).toBe('http://127.0.0.1:15401');
    }
  });

  it('give the migrator role to the migration step only, never to the running service', () => {
    const tenancy = LOCAL_SERVICES.find(({ name }) => name === 'tenancy');
    if (tenancy === undefined) throw new Error('no service');
    const migration = localMigrationEnv(tenancy, context, dotenv);
    expect(migration).toEqual({
      LOG_LEVEL: 'info',
      MIGRATION_DATABASE_URL:
        'postgresql://tenancy_migrator:fictional-migrator@127.0.0.1:15432/tenancy',
    });
    expect(JSON.stringify(localServiceEnv(tenancy, context, dotenv))).not.toContain('migrator');
  });

  it('run every service on its own port, under its own name, with the telemetry preload', () => {
    const passwords = Object.fromEntries(
      LOCAL_SERVICES.flatMap((service) => {
        const upper = service.name.toUpperCase();
        return [
          `${upper}_APP_PASSWORD`,
          `RABBITMQ_${upper}_PASSWORD`,
          ...(service.requires ?? []),
        ].map((key) => [key, 'x']);
      }),
    );
    const ports = LOCAL_SERVICES.map((service) => {
      const env = localServiceEnv(service, context, passwords);
      expect(env['OTEL_SERVICE_NAME']).toBe(service.name);
      expect(env['RABBITMQ_URL']).toMatch(new RegExp(`^amqp://${service.name}:`));
      return env['PORT'];
    });
    expect(new Set(ports).size).toBe(LOCAL_SERVICES.length);
    expect(SERVICE_ARGS).toEqual(['--import', '@workspace/telemetry/register', 'src/main.ts']);
  });

  it('names a missing password without its value', () => {
    const tenancy = LOCAL_SERVICES.find(({ name }) => name === 'tenancy');
    if (tenancy === undefined) throw new Error('a service');
    expect(() =>
      localServiceEnv(tenancy, context, { ...dotenv, TENANCY_APP_PASSWORD: '' }),
    ).toThrow('TENANCY_APP_PASSWORD');
  });
});

describe('the e2e fixtures', () => {
  it('give alice three tenants (East for the billing tests) and bob one she must never see', () => {
    expect(E2E_TENANTS.filter((tenant) => tenant.owner === 'alice')).toHaveLength(3);
    expect(E2E_TENANTS.filter((tenant) => tenant.owner === 'bob')).toHaveLength(1);
  });

  it("read the subject of a token's payload", () => {
    const payload = Buffer.from(JSON.stringify({ sub: 'a1b2c3' })).toString('base64url');
    expect(jwtSubject(`header.${payload}.signature`)).toBe('a1b2c3');
    const empty = Buffer.from(JSON.stringify({ aud: 'x' })).toString('base64url');
    expect(() => jwtSubject(`header.${empty}.signature`)).toThrow('no subject');
  });
});

describe('provisionedTenantId', () => {
  it("reads the tenant id from the provisioning CLI's last line, in lowercase", () => {
    expect(
      provisionedTenantId(
        'noise\n{"tenantId":"0A0A0A0A-0000-4000-8000-00000000000A","status":"active"}\n',
      ),
    ).toBe('0a0a0a0a-0000-4000-8000-00000000000a');
  });

  it.each([
    '',
    'not json',
    '{"tenantId":"not-a-uuid"}',
    '{"id":"0a0a0a0a-0000-4000-8000-00000000000a"}',
  ])('refuses %j', (stdout) => {
    expect(() => provisionedTenantId(stdout)).toThrow('no tenant id');
  });
});

describe('the self-service e2e user (docs/adr/0039)', () => {
  it('has a verified address, the test password and a name, so Keycloak asks nothing first', () => {
    const user: unknown = JSON.parse(signupUserInput('e2e-signup-abc', 'fictional-password'));
    expect(user).toEqual({
      username: 'e2e-signup-abc',
      email: 'e2e-signup-abc@example.test',
      firstName: 'Signup',
      lastName: 'Example',
      enabled: true,
      emailVerified: true,
      credentials: [{ type: 'password', value: 'fictional-password', temporary: false }],
    });
  });

  it('makes the user from stdin, so the password is never an argument', () => {
    expect(CREATE_USER_SCRIPT).toContain('kcadm.sh create users -r "$1" --config "$cfg" -f -');
    expect(CREATE_USER_SCRIPT).not.toContain('password=');
  });
});
