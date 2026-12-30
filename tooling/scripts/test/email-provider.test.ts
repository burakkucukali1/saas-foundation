import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  localEmailProvider,
  notificationEmailEnv,
  realmSmtpServer,
  resendCheckEnv,
  withoutResend,
} from '../src/infra/email-provider.ts';

const KEY = 'fictional-resend-key';
const resend = { RESEND_API_KEY: KEY, RESEND_EMAIL_FROM: 'mail@example.test' };
const ports = { MAILPIT_SMTP_PORT: 15025 };

describe('the local email provider (docs/adr/0048)', () => {
  it('is Mailpit without a Resend key, for the service and for Keycloak', () => {
    for (const dotenv of [{}, { RESEND_API_KEY: '', RESEND_EMAIL_FROM: '' }]) {
      const provider = localEmailProvider(dotenv);
      expect(notificationEmailEnv(provider, ports)).toEqual({
        EMAIL_FROM: 'notifications@example.test',
        RESEND_API_KEY: '',
        SMTP_URL: 'smtp://127.0.0.1:15025',
        SMTP_REQUIRE_TLS: 'false',
      });
      expect(realmSmtpServer(provider, 'Example Product')).toEqual({
        from: 'notifications@example.test',
        fromDisplayName: 'Example Product',
        host: 'mailpit',
        port: '1025',
        ssl: 'false',
        starttls: 'false',
        auth: 'false',
      });
    }
  });

  it('is Resend for both with the key and the sender, over TLS', () => {
    const provider = localEmailProvider(resend);
    expect(notificationEmailEnv(provider, ports)).toMatchObject({
      EMAIL_FROM: 'mail@example.test',
      RESEND_API_KEY: KEY,
    });
    expect(realmSmtpServer(provider, 'Example Product')).toEqual({
      from: 'mail@example.test',
      fromDisplayName: 'Example Product',
      host: 'smtp.resend.com',
      port: '465',
      ssl: 'true',
      starttls: 'false',
      auth: 'true',
      user: 'resend',
      password: KEY,
    });
  });

  it('refuses half a setting, naming the empty key and no value', () => {
    expect(() => localEmailProvider({ RESEND_API_KEY: KEY })).toThrow('RESEND_EMAIL_FROM is empty');
    expect(() => localEmailProvider({ RESEND_API_KEY: KEY })).not.toThrow(KEY);
    expect(() => localEmailProvider({ RESEND_EMAIL_FROM: 'mail@example.test' })).toThrow(
      'RESEND_API_KEY is empty',
    );
  });

  it('gives resend:check the settings of the env file over those of the shell, and only when set', () => {
    const shell = { PATH: '/bin', RESEND_API_KEY: 'from-the-shell' };
    expect(resendCheckEnv(shell, resend)).toEqual({
      PATH: '/bin',
      RESEND_LIVE: '1',
      ...resend,
    });
    expect(() => resendCheckEnv(shell, {})).toThrow('Resend is off');
    expect(() =>
      resendCheckEnv({ RESEND_EMAIL_FROM: 'shell@example.test' }, { RESEND_API_KEY: KEY }),
    ).toThrow('RESEND_EMAIL_FROM is empty');
  });

  it('is always Mailpit for the end-to-end tests', () => {
    expect(localEmailProvider(withoutResend(resend)).name).toBe('mailpit');
    const cli = readFileSync(
      path.join(import.meta.dirname, '..', 'src', 'web', 'web-cli.ts'),
      'utf8',
    );
    expect(cli).toContain("command === 'e2e' ? withoutResend(personal) : personal");
    // Keycloak too, whatever the last `infra:up` set.
    expect(cli).toContain('applyRealmEmail(context, dotenv)');
  });
});
