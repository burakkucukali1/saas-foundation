// The email service against the real Resend (docs/adr/0048). It runs only with a key and a sender in
// the environment, which `pnpm resend:check` takes from the env file; never in CI. It sends to
// Resend's own test addresses and to nobody else (https://resend.com/docs/dashboard/emails/send-test-emails).
// Nothing it reads or gets back is logged: a failure shows Resend's error code, not its message.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPool, runMigrations, withSettingsTransaction } from '@workspace/db';
import { readTokens } from '@workspace/design-tokens';
import { createLogger } from '@workspace/logger';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EmailSender } from '../src/application/email-sender.ts';
import { invitationEmails } from '../src/application/invitation-emails.ts';
import { dispatchSystemEmails } from '../src/application/system-emails.ts';
import { emailProvider, SERVICE_NAME } from '../src/config.ts';
import { LOCALES, type Locale } from '../src/domain/notification.ts';
import {
  renderSystemEmail,
  SYSTEM_EMAIL_KINDS,
  type SystemEmail,
  type SystemEmailKind,
} from '../src/domain/system-email.ts';
import { createEmailSender } from '../src/infrastructure/email-provider.ts';
import {
  postgresDirectEmailLog,
  postgresSystemEmailQueue,
  SYSTEM_EMAILS_SETTING,
} from '../src/infrastructure/postgres-system-emails.ts';

const apiKey = process.env['RESEND_API_KEY'] ?? '';
const from = process.env['RESEND_EMAIL_FROM'] ?? '';

/** Resend takes the email, and its delivery succeeds. */
const DELIVERED = 'delivered@resend.dev';
/** Resend takes the email, and its delivery bounces afterwards. */
const BOUNCED = 'bounced@resend.dev';

/** Resend limits how many requests a second it takes from one team. */
const PAUSE_MS = 700;

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';

function sender(key: string): EmailSender {
  const real = createEmailSender(
    emailProvider({ RESEND_API_KEY: key, SMTP_URL: undefined, SMTP_REQUIRE_TLS: true }),
    { from, brand: { productName: 'SaaS Foundation', tokens: readTokens() } },
  );
  return {
    async send(message) {
      expect([DELIVERED, BOUNCED]).toContain(message.to);
      await sleep(PAUSE_MS);
      await real.send(message);
    },
  };
}

function emailOf(kind: SystemEmailKind): SystemEmail {
  return kind === 'welcome'
    ? { kind, params: { tenantName: 'Nordwind Küche & Co' } }
    : { kind, params: {} };
}

interface Row {
  status: string;
  attempts: number;
  address: string | null;
  last_error: string | null;
  failure: string | null;
}

describe.skipIf(apiKey === '' || from === '')('the email service through the real Resend', () => {
  let postgres: TestPostgres | undefined;
  let appPool: pg.Pool | undefined;

  function app(): pg.Pool {
    if (appPool === undefined) throw new Error('no app pool');
    return appPool;
  }

  beforeAll(async () => {
    const logger = createLogger({ name: 'resend-live', level: 'silent' });
    postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
    await runMigrations({
      service: SERVICE_NAME,
      connectionString: postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME),
      directory: path.join(import.meta.dirname, '..', 'migrations'),
      logger,
    });
    appPool = createPool({
      connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
      applicationName: 'resend-live',
      logger,
    });
  });

  afterAll(async () => {
    await appPool?.end();
    await postgres?.stop();
  });

  async function rowOf(id: string): Promise<Row | undefined> {
    return withSettingsTransaction(app(), { [SYSTEM_EMAILS_SETTING]: 'on' }, async (client) => {
      const result = await client.query<Row>(
        'SELECT status, attempts, address, last_error, failure FROM system_emails WHERE id = $1',
        [id],
      );
      return result.rows[0];
    });
  }

  async function queued(to: string, email: SystemEmail, locale: Locale): Promise<string> {
    const id = randomUUID();
    await postgresSystemEmailQueue(app()).add(id, { to, locale, email }, new Date());
    return id;
  }

  const round = (key = apiKey) =>
    dispatchSystemEmails({
      queue: postgresSystemEmailQueue(app()),
      sender: sender(key),
      clock: () => new Date(),
    });

  const SENT: Row = {
    status: 'sent',
    attempts: 1,
    address: null,
    last_error: null,
    failure: null,
  };

  it.each(LOCALES.flatMap((locale) => SYSTEM_EMAIL_KINDS.map((kind) => ({ kind, locale }))))(
    'sends "$kind" in $locale to the address that is delivered',
    async ({ kind, locale }) => {
      const id = await queued(DELIVERED, emailOf(kind), locale);
      await round();
      expect(await rowOf(id)).toEqual(SENT);
    },
  );

  it('counts an email that bounces later as sent: the provider took it (ADR 0048)', async () => {
    const id = await queued(BOUNCED, emailOf('welcome'), 'en');
    await round();
    expect(await rowOf(id)).toEqual(SENT);
  });

  it.each(LOCALES)(
    'sends an invitation in %s and keeps neither address nor link',
    async (locale) => {
      const id = randomUUID();
      await invitationEmails({
        sender: sender(apiKey),
        log: postgresDirectEmailLog(app()),
        clock: () => new Date(),
        newId: () => id,
        sleep: (ms) => sleep(ms),
        onLogFailure: (error) => {
          throw error;
        },
      }).send({
        tenantId: TENANT,
        to: DELIVERED,
        locale,
        tenantName: 'Nordwind Küche & Co',
        acceptUrl: 'https://app.example.test/invitations/accept?token=fictional',
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      });
      expect(await rowOf(id)).toEqual(SENT);
    },
  );

  it('takes a repeated email once, by its idempotency key', async () => {
    const message = {
      to: DELIVERED,
      content: renderSystemEmail(emailOf('two-factor-enabled'), 'en'),
      idempotencyKey: `resend-live/${randomUUID()}`,
    };
    await sender(apiKey).send(message);
    await expect(sender(apiKey).send(message)).resolves.toBeUndefined();
  });

  it('gives up an email that Resend refuses for good', async () => {
    const id = await queued(DELIVERED, emailOf('two-factor-disabled'), 'en');
    // The email's key, already used for another text: Resend refuses the second one.
    await sender(apiKey).send({
      to: DELIVERED,
      content: renderSystemEmail(emailOf('two-factor-enabled'), 'en'),
      idempotencyKey: `system-email/${id}`,
    });
    await round();
    expect(await rowOf(id)).toMatchObject({
      status: 'failed',
      attempts: 1,
      failure: 'permanent',
      last_error: 'EmailSendError (409 invalid_idempotent_request)',
    });
  });

  it('keeps an email waiting while the key is refused', async () => {
    const id = await queued(DELIVERED, emailOf('welcome'), 'de');
    await round('re_fictional_key_that_resend_does_not_know'); // gitleaks:allow (fictional)
    expect(await rowOf(id)).toMatchObject({ status: 'queued', attempts: 1, address: DELIVERED });
  });
});
