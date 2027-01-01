import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EmailSendError } from '../src/application/email-sender.ts';
import {
  dispatchSystemEmails,
  type SystemEmailQueue,
  type SystemEmailRequest,
} from '../src/application/system-emails.ts';
import { SERVICE_NAME } from '../src/config.ts';
import { FIRST_RETRY_DELAY_MS, LOCALES } from '../src/domain/notification.ts';
import { admitReset } from '../src/domain/password-reset.ts';
import {
  postgresDirectEmailLog,
  postgresPasswordResetLog,
  postgresSecurityNoticeLog,
  postgresSystemEmailQueue,
  SYSTEM_EMAILS_SETTING,
  UNREADABLE,
} from '../src/infrastructure/postgres-system-emails.ts';
import { recordingSender } from '../test/support/in-memory-notifications.ts';

// The system emails' ports against a real database, through the service's migrations and app role.
// Each test looks at its own emails only, by id.

const logger = createLogger({ name: 'notification-it', level: 'silent' });
let postgres: TestPostgres | undefined;
let appPool: pg.Pool | undefined;

function app(): pg.Pool {
  if (appPool === undefined) throw new Error('no app pool');
  return appPool;
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME),
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  appPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'notification-it',
    logger,
  });
});

afterAll(async () => {
  await appPool?.end();
  await postgres?.stop();
});

const START = new Date('2026-12-30T10:00:00.000Z');
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const welcome: SystemEmailRequest = {
  tenantId: TENANT,
  to: 'owner@example.test',
  locale: 'en',
  email: { kind: 'welcome', params: { tenantName: 'North' } },
};

interface Row {
  tenant_id: string | null;
  status: string;
  attempts: number;
  address: string | null;
  params: unknown;
  last_error: string | null;
  failure: string | null;
  next_attempt_at: Date;
  sent_at: Date | null;
}

function service<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return withSettingsTransaction(app(), { [SYSTEM_EMAILS_SETTING]: 'on' }, work);
}

async function rowOf(id: string): Promise<Row | undefined> {
  return service(async (client) => {
    const result = await client.query<Row>(
      `SELECT tenant_id, status, attempts, address, params, last_error, failure, next_attempt_at, sent_at
         FROM system_emails WHERE id = $1`,
      [id],
    );
    return result.rows[0];
  });
}

/** The queue, seeing one email only: tests do not depend on each other's rows. */
function only(id: string): SystemEmailQueue {
  const queue = postgresSystemEmailQueue(app());
  return {
    ...queue,
    due: async (_limit, now) => (await queue.due(1000, now)).filter((due) => due === id),
  };
}

async function queued(request = welcome): Promise<string> {
  const id = randomUUID();
  await postgresSystemEmailQueue(app()).add(id, request, START);
  return id;
}

describe('the queue of system emails on PostgreSQL', () => {
  it('sends a queued email once, and then keeps neither its address nor its facts', async () => {
    const id = await queued();
    const sender = recordingSender();
    const round = () => dispatchSystemEmails({ queue: only(id), sender, clock: () => START });
    expect(await round()).toMatchObject({ sent: 1 });
    expect(await round()).toMatchObject({ sent: 0 });
    expect(sender.sent).toMatchObject([{ to: 'owner@example.test', subject: 'Welcome to North' }]);
    expect(await rowOf(id)).toMatchObject({
      status: 'sent',
      attempts: 1,
      tenant_id: TENANT,
      address: null,
      params: {},
      sent_at: START,
    });
  });

  it('reads every kind back as it was queued', async () => {
    for (const [kind, german] of [
      ['two-factor-enabled', 'ist aktiv'],
      ['two-factor-disabled', 'ist ausgeschaltet'],
      ['recovery-codes-regenerated', 'neue Wiederherstellungscodes'],
    ] as const) {
      const id = await queued({ to: 'a@example.test', locale: 'de', email: { kind, params: {} } });
      const sender = recordingSender();
      await dispatchSystemEmails({ queue: only(id), sender, clock: () => START });
      expect(sender.sent, kind).toHaveLength(1);
      expect(sender.sent[0]?.subject).toContain(german);
      expect((await rowOf(id))?.tenant_id).toBeNull();
    }
  });

  it('stores an email in every language (docs/adr/0056)', async () => {
    const subjects = { en: 'is on', de: 'ist aktiv', tr: 'açıldı' };
    for (const locale of LOCALES) {
      const id = await queued({
        to: 'a@example.test',
        locale,
        email: { kind: 'two-factor-enabled', params: {} },
      });
      const sender = recordingSender();
      await dispatchSystemEmails({ queue: only(id), sender, clock: () => START });
      expect(sender.sent, locale).toHaveLength(1);
      expect(sender.sent[0]?.subject).toContain(subjects[locale]);
    }
  });

  it('refuses a language there is no text for', async () => {
    await expect(queued({ ...welcome, locale: 'fr' as 'en' })).rejects.toThrow(/check constraint/);
  });

  it('keeps a failed attempt due later, and a refused email as given up with its address', async () => {
    const id = await queued();
    const sender = recordingSender();
    sender.fail = new EmailSendError('503 service_unavailable', { retryable: true });
    await dispatchSystemEmails({ queue: only(id), sender, clock: () => START });
    const later = await rowOf(id);
    expect(later).toMatchObject({ status: 'queued', attempts: 1, failure: null });
    expect(later?.next_attempt_at).toEqual(new Date(START.getTime() + FIRST_RETRY_DELAY_MS));
    // Not before its time, neither listed nor taken by its id.
    const queue = postgresSystemEmailQueue(app());
    expect(await queue.due(1000, START)).not.toContain(id);
    const early = await queue.attempt(id, START, () => {
      throw new Error('sent too early');
    });
    expect(early).toBe('skipped');

    sender.fail = new EmailSendError('422 invalid_parameter', { retryable: false });
    const clock = (): Date => later?.next_attempt_at ?? START;
    await dispatchSystemEmails({ queue: only(id), sender, clock });
    expect(await rowOf(id)).toMatchObject({
      status: 'failed',
      attempts: 2,
      failure: 'permanent',
      last_error: 'EmailSendError (422 invalid_parameter)',
      address: 'owner@example.test',
    });
  });

  it('gives up a row it cannot read', async () => {
    const id = await queued();
    await service((client) =>
      client.query(`UPDATE system_emails SET kind = 'retired-kind' WHERE id = $1`, [id]),
    );
    const sender = recordingSender();
    await dispatchSystemEmails({ queue: only(id), sender, clock: () => START });
    expect(sender.sent).toEqual([]);
    expect(await rowOf(id)).toMatchObject({ status: 'failed', last_error: UNREADABLE });
  });

  it('never sends one email from two dispatchers at once', async () => {
    const id = await queued();
    const queue = postgresSystemEmailQueue(app());
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let started: () => void = () => undefined;
    const sending = new Promise<void>((resolve) => (started = resolve));
    const first = queue.attempt(id, START, async () => {
      started();
      await held;
      return { status: 'sent', attempts: 1, at: START };
    });
    try {
      await sending;
      const second = await queue.attempt(id, START, () => {
        throw new Error('the second dispatcher must not send');
      });
      expect(second).toBe('skipped');
    } finally {
      // Always, so a failure here does not leave the first transaction (and the pool) waiting.
      release();
    }
    expect(await first).toMatchObject({ status: 'sent' });
  });
});

describe('the security notices on PostgreSQL (docs/adr/0053)', () => {
  const notice: SystemEmailRequest = {
    to: 'user@example.test',
    locale: 'de',
    email: { kind: 'two-factor-enabled', params: {} },
  };

  it('are queued once per change, also when two instances see it at the same time', async () => {
    const log = postgresSecurityNoticeLog(app());
    const [id, other] = [randomUUID(), randomUUID()];
    expect(await log.unknown([])).toEqual([]);
    expect([...(await log.unknown([id, other]))].sort()).toEqual([id, other].sort());
    await Promise.all([log.add(id, notice, START), log.add(id, notice, START)]);
    expect(await log.unknown([id, other])).toEqual([other]);
    expect(await rowOf(id)).toMatchObject({ status: 'queued', tenant_id: null, attempts: 0 });

    const sender = recordingSender();
    await dispatchSystemEmails({ queue: only(id), sender, clock: () => START });
    expect(sender.sent).toMatchObject([{ to: 'user@example.test' }]);
    // A change read again after its notice went out does not send it a second time.
    await log.add(id, notice, START);
    expect(await rowOf(id)).toMatchObject({ status: 'sent', address: null });
  });
});

describe('the record of an email that is sent at once', () => {
  it('keeps the state only, and is never due', async () => {
    const id = randomUUID();
    const log = postgresDirectEmailLog(app());
    await log.start({ id, tenantId: TENANT, kind: 'invitation', locale: 'en' });
    expect(await rowOf(id)).toMatchObject({ status: 'queued', address: null, params: {} });
    const farFuture = new Date('2100-01-01T00:00:00.000Z');
    expect(await postgresSystemEmailQueue(app()).due(1000, farFuture)).not.toContain(id);
    await log.finish(id, { status: 'failed', attempts: 3, error: 'E', failure: 'exhausted' });
    expect(await rowOf(id)).toMatchObject({ status: 'failed', attempts: 3, failure: 'exhausted' });
  });
});

describe('the record of the password reset emails', () => {
  const entry = (subject: string, at = START) => ({
    id: randomUUID(),
    subject,
    locale: 'de' as const,
    at,
    since: new Date(at.getTime() - 24 * 60 * 60 * 1000),
  });

  it("decides on the user's own earlier emails that did not fail, within the window", async () => {
    const log = postgresPasswordResetLog(app());
    const subject = `reset-${randomUUID()}`;
    const old = entry(subject, new Date(START.getTime() - 25 * 60 * 60 * 1000));
    const failed = entry(subject, new Date(START.getTime() - 60_000));
    const sent = entry(subject, new Date(START.getTime() - 120_000));
    for (const each of [old, failed, sent, entry(`reset-${randomUUID()}`)]) {
      expect(await log.admit(each, () => 'admitted')).toBe('admitted');
    }
    await log.finish(failed.id, {
      status: 'failed',
      attempts: 1,
      error: 'E',
      failure: 'exhausted',
    });
    await log.finish(sent.id, { status: 'sent', attempts: 1, at: START });
    let seen: readonly Date[] = [];
    const refused = entry(subject);
    const answer = await log.admit(refused, (earlier) => {
      seen = earlier;
      return 'too-soon';
    });
    expect(answer).toBe('too-soon');
    expect(seen).toEqual([sent.at]);
    // A refused request leaves no row, and a recorded one is never the dispatcher's.
    expect(await rowOf(refused.id)).toBeUndefined();
    expect(await rowOf(sent.id)).toMatchObject({ status: 'sent', address: null, params: {} });
    const farFuture = new Date('2100-01-01T00:00:00.000Z');
    expect(await postgresSystemEmailQueue(app()).due(1000, farFuture)).not.toContain(old.id);
  });

  it('decides two requests of one user at once one after the other', async () => {
    const log = postgresPasswordResetLog(app());
    const subject = `reset-${randomUUID()}`;
    const answers = await Promise.all(
      Array.from({ length: 5 }, () =>
        log.admit(entry(subject), (earlier) => (earlier.length === 0 ? 'admitted' : 'too-soon')),
      ),
    );
    expect(answers.filter((answer) => answer === 'admitted')).toHaveLength(1);
  });

  it('lets one of several requests at once be the fifth of the day, and none the sixth', async () => {
    const log = postgresPasswordResetLog(app());
    const subject = `reset-${randomUUID()}`;
    const minutesAgo = (minutes: number): Date => new Date(START.getTime() - minutes * 60_000);
    for (const minutes of [40, 30, 20, 10]) {
      await log.admit(entry(subject, minutesAgo(minutes)), () => 'admitted');
    }
    const answers = await Promise.all(
      Array.from({ length: 5 }, () =>
        log.admit(entry(subject), (earlier) => admitReset(earlier, START)),
      ),
    );
    expect(answers.toSorted()).toEqual(['admitted', ...Array<string>(4).fill('daily-limit')]);
  });

  it('refuses to record the outcome of an email it does not have', async () => {
    const log = postgresPasswordResetLog(app());
    await expect(
      log.finish(randomUUID(), { status: 'sent', attempts: 1, at: START }),
    ).rejects.toThrow('no such email');
  });

  it("uses the partial index for the limit's query", async () => {
    const plan = await withSettingsTransaction(
      app(),
      { [SYSTEM_EMAILS_SETTING]: 'on' },
      async (client) => {
        // A small table: without this the planner may scan it whole, which proves nothing.
        await client.query('SET LOCAL enable_seqscan = off');
        const result = await client.query<{ 'QUERY PLAN': string }>(
          `EXPLAIN SELECT created_at FROM system_emails
            WHERE subject = $1 AND kind = 'password-reset' AND status <> 'failed' AND created_at > $2
            ORDER BY created_at DESC`,
          ['user-a', START],
        );
        return result.rows.map((row) => row['QUERY PLAN']).join('\n');
      },
    );
    expect(plan).toContain('system_emails_subject_idx');
  });
});

describe('row-level security of the system emails', () => {
  it('holds for the app role', async () => {
    expect(await rowSecurityProblems(app())).toEqual([]);
  });

  it('shows nothing to a tenant or without the setting, and lets neither write', async () => {
    const id = await queued();
    const select = 'SELECT id FROM system_emails WHERE id = $1';
    const seen = await withTenantTransaction(app(), TENANT, (client) => client.query(select, [id]));
    expect(seen.rows).toEqual([]);
    expect((await app().query(select, [id])).rows).toEqual([]);
    // Not even with the setting, inside a tenant's transaction.
    const both = await withSettingsTransaction(
      app(),
      { [SYSTEM_EMAILS_SETTING]: 'on', 'app.tenant_id': TENANT },
      (client) => client.query(select, [id]),
    );
    expect(both.rows).toEqual([]);
    await expect(
      withTenantTransaction(app(), TENANT, (client) =>
        client.query(
          `INSERT INTO system_emails (id, kind, locale, next_attempt_at) VALUES ($1, 'welcome', 'en', now())`,
          [randomUUID()],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});
