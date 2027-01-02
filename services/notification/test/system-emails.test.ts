import { describe, expect, it } from 'vitest';
import { EmailSendError, RENDER_FAILED } from '../src/application/email-sender.ts';
import {
  DIRECT_RETRY_DELAYS_MS,
  DIRECT_RETRY_WINDOW_MS,
  EmailUnavailableError,
  invitationEmails,
  type InvitationEmailDependencies,
} from '../src/application/invitation-emails.ts';
import {
  dispatchSystemEmails,
  systemEmails,
  type SystemEmailRequest,
} from '../src/application/system-emails.ts';
import { LOCALES, MAX_ATTEMPTS, MAX_RETRY_DELAY_MS } from '../src/domain/notification.ts';
import {
  renderSystemEmail,
  SYSTEM_EMAIL_KINDS,
  SYSTEM_TEMPLATES,
  type SystemEmail,
} from '../src/domain/system-email.ts';
import { recordingSender } from './support/in-memory-notifications.ts';
import { inMemorySystemEmails } from './support/in-memory-system-emails.ts';
import { textOf } from './support/rendered.ts';

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const START = new Date('2026-12-30T10:00:00.000Z');

const welcome: SystemEmailRequest = {
  tenantId: TENANT,
  to: 'owner@example.test',
  locale: 'de',
  email: { kind: 'welcome', params: { tenantName: 'North' } },
};

function setup() {
  const memory = inMemorySystemEmails();
  const sender = recordingSender();
  const time = { now: START };
  const clock = (): Date => time.now;
  let ids = 0;
  const newId = (): string => {
    ids += 1;
    return `id-${String(ids)}`;
  };
  return {
    ...memory,
    sender,
    time,
    clock,
    newId,
    emails: systemEmails({ queue: memory.queue, clock, newId }),
    round: () => dispatchSystemEmails({ queue: memory.queue, sender, clock }),
  };
}

describe('the system email templates', () => {
  it('have a text for every kind in every language', () => {
    expect(Object.keys(SYSTEM_TEMPLATES).sort()).toEqual([...SYSTEM_EMAIL_KINDS].sort());
    for (const kind of SYSTEM_EMAIL_KINDS) {
      expect(Object.keys(SYSTEM_TEMPLATES[kind]).sort()).toEqual([...LOCALES].sort());
    }
  });

  it.each([
    ['two-factor-enabled', 'Two-factor authentication is on', 'ist aktiv', 'açıldı'],
    ['two-factor-disabled', 'Two-factor authentication is off', 'ist ausgeschaltet', 'kapatıldı'],
    [
      'recovery-codes-regenerated',
      'You have new recovery codes',
      'neue Wiederherstellungscodes',
      'Yeni kurtarma kodlarınız var',
    ],
  ] as const)('%s says what changed and what to do otherwise', (kind, english, german, turkish) => {
    const email: SystemEmail = { kind, params: {} };
    const en = renderSystemEmail(email, 'en');
    expect(en.subject).toBe(english);
    expect(textOf(en)).toContain('If this was not you');
    expect(en.locale).toBe('en');
    const de = renderSystemEmail(email, 'de');
    expect(de.subject).toContain(german);
    expect(textOf(de)).toContain('Wenn Sie das nicht waren');
    const tr = renderSystemEmail(email, 'tr');
    expect(tr.subject).toContain(turkish);
    expect(textOf(tr)).toContain('Bunu siz yapmadıysanız');
    // A security notice holds no link: a reader learns not to follow one.
    expect(`${textOf(en)}${textOf(de)}${textOf(tr)}`).not.toMatch(/https?:/);
  });

  it.each([
    ['en', 'Your password alone is now enough'],
    ['de', 'genügt jetzt Ihr Passwort'],
    ['tr', 'yalnızca şifreniz yeterli'],
  ] as const)('says in %s that the password alone is enough again', (locale, words) => {
    const email: SystemEmail = { kind: 'two-factor-disabled', params: {} };
    expect(textOf(renderSystemEmail(email, locale))).toContain(words);
  });
});

describe('the queue of system emails', () => {
  it('stores an email and sends it in the next round, in its language, once', async () => {
    const { emails, rows, sender, round } = setup();
    await emails.queue(welcome);
    expect(sender.sent).toEqual([]);
    expect(rows).toMatchObject([{ kind: 'welcome', tenantId: TENANT, status: 'queued' }]);
    expect(await round()).toEqual({ sent: 1, retrying: 0, failed: 0, errors: 0 });
    expect(sender.sent).toMatchObject([
      {
        to: 'owner@example.test',
        subject: 'Willkommen bei North',
        idempotencyKey: 'system-email/id-1',
      },
    ]);
    expect(rows).toMatchObject([{ status: 'sent', attempts: 1, queued: undefined }]);
    expect(await round()).toMatchObject({ sent: 0 });
  });

  it('offers no way to stop an email about an account or its security (docs/adr/0069)', async () => {
    const { emails, sender, round } = setup();
    await emails.queue(welcome);
    for (const kind of SYSTEM_EMAIL_KINDS) {
      if (kind !== 'welcome') await emails.queue({ ...welcome, email: { kind, params: {} } });
    }
    await round();
    expect(sender.sent).toHaveLength(SYSTEM_EMAIL_KINDS.length);
    for (const each of sender.sent) {
      expect(each.unsubscribeUrl).toBeUndefined();
      expect(each.text).not.toContain('/unsubscribe');
      // They inform only, so a changed text may go out again (docs/adr/0070).
      expect(each.repeatable).toBe(true);
    }
  });

  it('tries again with the same idempotency key, then gives up as exhausted', async () => {
    const { emails, rows, sender, round, time } = setup();
    await emails.queue(welcome);
    sender.fail = new EmailSendError('503 service_unavailable', { retryable: true });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await round();
      time.now = rows[0]?.nextAttemptAt ?? START;
    }
    expect(new Set(sender.keys)).toEqual(new Set(['system-email/id-1']));
    expect(sender.keys).toHaveLength(MAX_ATTEMPTS);
    expect(rows).toMatchObject([
      {
        status: 'failed',
        failure: 'exhausted',
        attempts: MAX_ATTEMPTS,
        lastError: 'EmailSendError (503 service_unavailable)',
      },
    ]);
  });

  it('gives up at once after a permanent error, and never tries it again', async () => {
    const { emails, rows, sender, round, time } = setup();
    await emails.queue(welcome);
    sender.fail = new EmailSendError('422 invalid_parameter', { retryable: false });
    expect(await round()).toMatchObject({ failed: 1, retrying: 0 });
    expect(rows).toMatchObject([{ status: 'failed', failure: 'permanent', attempts: 1 }]);
    sender.fail = undefined;
    time.now = new Date(START.getTime() + 24 * 3_600_000);
    expect(await round()).toMatchObject({ sent: 0 });
  });

  it('waits as long as the provider asks, but no longer than an hour', async () => {
    for (const [asked, waited] of [
      [120_000, 120_000],
      [90 * 3_600_000, MAX_RETRY_DELAY_MS],
    ] as const) {
      const { emails, rows, sender, round } = setup();
      await emails.queue(welcome);
      sender.fail = new EmailSendError('429 rate_limit_exceeded', {
        retryable: true,
        retryAfterMs: asked,
      });
      await round();
      expect((rows[0]?.nextAttemptAt.getTime() ?? 0) - START.getTime()).toBe(waited);
    }
  });

  it('gives up an email it cannot write', async () => {
    const { emails, rows, round } = setup();
    const unknown = { kind: 'retired-kind', params: {} } as unknown as SystemEmail;
    await emails.queue({ ...welcome, email: unknown });
    expect(await round()).toMatchObject({ failed: 1 });
    expect(rows).toMatchObject([{ failure: 'permanent', lastError: RENDER_FAILED }]);
  });
});

describe('an invitation email, sent while the caller waits', () => {
  const invitation = {
    tenantId: TENANT,
    to: 'invitee@example.test',
    locale: 'en',
    tenantName: 'North',
    acceptUrl: 'http://localhost:3000/invitations/accept?token=fictional-secret',
    expiresAt: new Date('2027-01-06T10:00:00.000Z'),
  } as const;

  function direct(overrides: Partial<InvitationEmailDependencies> = {}) {
    const base = setup();
    const pauses: number[] = [];
    const logFailures: unknown[] = [];
    const emails = invitationEmails({
      sender: base.sender,
      log: base.log,
      clock: base.clock,
      newId: base.newId,
      sleep: (ms) => {
        pauses.push(ms);
        base.time.now = new Date(base.time.now.getTime() + ms);
        return Promise.resolve();
      },
      onLogFailure: (error) => logFailures.push(error),
      ...overrides,
    });
    return { ...base, invitations: emails, pauses, logFailures };
  }

  it('is recorded as sent, without its address or its link', async () => {
    const { invitations, rows, sender } = direct();
    await invitations.send(invitation);
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.text).toContain(invitation.acceptUrl);
    expect(sender.sent[0]?.unsubscribeUrl).toBeUndefined();
    // Its link is a secret: never a second email with it (docs/adr/0070).
    expect(sender.sent[0]?.repeatable).toBeUndefined();
    expect(sender.sent[0]?.text).not.toContain('/unsubscribe');
    expect(rows).toMatchObject([
      { kind: 'invitation', tenantId: TENANT, status: 'sent', attempts: 1, queued: undefined },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/fictional-secret|invitee@/);
  });

  it('is never taken by the dispatcher, whatever its state', async () => {
    const { invitations, sender, round } = direct();
    sender.fail = new EmailSendError('422 invalid_parameter', { retryable: false });
    await expect(invitations.send(invitation)).rejects.toThrow(EmailUnavailableError);
    sender.fail = undefined;
    expect(await round()).toEqual({ sent: 0, retrying: 0, failed: 0, errors: 0 });
  });

  it('is tried again after short pauses, then reported and recorded as failed', async () => {
    const { invitations, rows, sender, pauses } = direct();
    sender.fail = new EmailSendError('ECONNECTION', { retryable: true });
    await expect(invitations.send(invitation)).rejects.toThrow(EmailUnavailableError);
    expect(pauses).toEqual(DIRECT_RETRY_DELAYS_MS);
    expect(sender.keys).toEqual(['invitation/id-1', 'invitation/id-1', 'invitation/id-1']);
    expect(rows).toMatchObject([{ status: 'failed', failure: 'exhausted', attempts: 3 }]);
  });

  it('succeeds when a later attempt does', async () => {
    const { invitations, rows, sender } = direct({
      sleep: () => {
        sender.fail = undefined;
        return Promise.resolve();
      },
    });
    sender.fail = new EmailSendError('ECONNECTION', { retryable: true });
    await invitations.send(invitation);
    expect(rows).toMatchObject([{ status: 'sent', attempts: 2 }]);
  });

  it('is not tried again after a permanent error, or past the time the caller waits', async () => {
    for (const [error, failure] of [
      [new EmailSendError('422 invalid_parameter', { retryable: false }), 'permanent'],
      [
        new EmailSendError('429 rate_limit_exceeded', {
          retryable: true,
          retryAfterMs: DIRECT_RETRY_WINDOW_MS + 1,
        }),
        'exhausted',
      ],
    ] as const) {
      const { invitations, rows, sender, pauses } = direct();
      sender.fail = error;
      await expect(invitations.send(invitation)).rejects.toThrow(EmailUnavailableError);
      expect(pauses).toEqual([]);
      expect(rows).toMatchObject([{ status: 'failed', failure, attempts: 1 }]);
    }
  });

  it('counts the time an attempt took, so a slow one is not tried again', async () => {
    let now = START.getTime();
    const { invitations, rows, pauses } = direct({
      clock: () => new Date(now),
      sender: {
        send: () => {
          now += DIRECT_RETRY_WINDOW_MS;
          return Promise.reject(new EmailSendError('ETIMEDOUT', { retryable: true }));
        },
      },
    });
    await expect(invitations.send(invitation)).rejects.toThrow(EmailUnavailableError);
    expect(pauses).toEqual([]);
    expect(rows).toMatchObject([{ status: 'failed', failure: 'exhausted', attempts: 1 }]);
  });

  it('is not sent when it cannot be recorded first', async () => {
    const { invitations, sender } = direct({
      log: { start: () => Promise.reject(new Error('down')), finish: () => Promise.resolve() },
    });
    await expect(invitations.send(invitation)).rejects.toThrow('down');
    expect(sender.sent).toEqual([]);
  });

  it('stays sent when only its outcome cannot be recorded, and that is reported', async () => {
    const { invitations, sender, logFailures } = direct({
      log: { start: () => Promise.resolve(), finish: () => Promise.reject(new Error('down')) },
    });
    await expect(invitations.send(invitation)).resolves.toBeUndefined();
    expect(sender.sent).toHaveLength(1);
    expect(logFailures).toHaveLength(1);
  });
});
