import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  afterFailure,
  ERROR_MAX_LENGTH,
  FIRST_RETRY_DELAY_MS,
  LOCALES,
  type Locale,
  MAX_ATTEMPTS,
  NOTIFICATION_KINDS,
  retryDelayMs,
  type Notification,
} from '../src/domain/notification.ts';
import { renderInvitationEmail } from '../src/domain/invitation-email.ts';
import { renderSystemEmail } from '../src/domain/system-email.ts';
import { renderEmail, TEMPLATES } from '../src/domain/templates.ts';
import { textOf } from './support/rendered.ts';

const NOW = new Date('2026-12-19T10:00:00.000Z');

/** The page of an unsubscribe link (fictional). */
const UNSUBSCRIBE = 'http://localhost:3000/unsubscribe?token=fictional';

const planChanged: Notification = {
  id: '0f000000-0000-4000-8000-000000000001',
  kind: 'plan-changed',
  params: { plan: 'standard', previousPlan: 'free' },
  occurredAt: NOW,
};

const limitReached: Notification = {
  id: '0f000000-0000-4000-8000-000000000002',
  kind: 'limit-reached',
  params: { meter: 'members', limit: 3 },
  occurredAt: NOW,
};

describe('retries', () => {
  it('waits twice as long before each further attempt', () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([
      FIRST_RETRY_DELAY_MS,
      FIRST_RETRY_DELAY_MS * 2,
      FIRST_RETRY_DELAY_MS * 4,
      FIRST_RETRY_DELAY_MS * 8,
    ]);
  });

  it('tries again later after a failed attempt that is not the last', () => {
    expect(afterFailure(0, 'ECONNREFUSED', NOW)).toEqual({
      status: 'pending',
      attempts: 1,
      nextAttemptAt: new Date(NOW.getTime() + FIRST_RETRY_DELAY_MS),
      error: 'ECONNREFUSED',
    });
  });

  it('gives up after the last attempt', () => {
    expect(afterFailure(MAX_ATTEMPTS - 2, 'timeout', NOW).status).toBe('pending');
    expect(afterFailure(MAX_ATTEMPTS - 1, 'timeout', NOW)).toEqual({
      status: 'failed',
      attempts: MAX_ATTEMPTS,
      error: 'timeout',
      failure: 'exhausted',
    });
  });

  it('gives up at once after an error that will not pass', () => {
    expect(afterFailure(0, 'refused', NOW, { retryable: false })).toEqual({
      status: 'failed',
      attempts: 1,
      error: 'refused',
      failure: 'permanent',
    });
  });

  it('keeps at most a short error text', () => {
    const outcome = afterFailure(0, 'x'.repeat(ERROR_MAX_LENGTH + 50), NOW);
    expect(outcome.status === 'pending' && outcome.error.length).toBe(ERROR_MAX_LENGTH);
  });
});

describe('email templates', () => {
  it('has a text for every kind in every language', () => {
    expect(Object.keys(TEMPLATES).sort()).toEqual([...NOTIFICATION_KINDS].sort());
    for (const kind of NOTIFICATION_KINDS) {
      expect(Object.keys(TEMPLATES[kind]).sort()).toEqual([...LOCALES].sort());
    }
  });

  it('writes a plan change in each language, with the tenant and both plans', () => {
    const en = renderEmail(planChanged, 'en', 'North', UNSUBSCRIBE);
    expect(en.subject).toBe('North: plan changed to standard');
    expect(textOf(en)).toContain('The plan of North changed from free to standard.');
    expect(textOf(en)).toContain('You can stop them in the workspace’s settings.');
    const de = renderEmail(planChanged, 'de', 'North', UNSUBSCRIBE);
    expect(de.subject).toBe('North: Tarif auf standard geändert');
    expect(textOf(de)).toContain('Der Tarif von North wurde von free auf standard geändert.');
    const tr = renderEmail(planChanged, 'tr', 'North', UNSUBSCRIBE);
    expect(tr.subject).toBe('North: plan değişti, yeni plan standard');
    expect(textOf(tr)).toContain(
      'North çalışma alanının planı değişti: önceki free, yeni standard.',
    );
  });

  it('ends with the link that stops the emails, in each language (docs/adr/0069)', () => {
    for (const [locale, label] of [
      ['en', 'Stop these emails'],
      ['de', 'Diese E-Mails abbestellen'],
      ['tr', 'Bu e-postaları durdur'],
    ] as const) {
      const text = textOf(renderEmail(planChanged, locale, 'North', UNSUBSCRIBE));
      expect(text.trimEnd().endsWith(`${label}: ${UNSUBSCRIBE}`)).toBe(true);
    }
  });

  it('writes a reached limit with the meter and the limit', () => {
    expect(renderEmail(limitReached, 'en', 'North', UNSUBSCRIBE)).toMatchObject({
      subject: 'North: limit reached for members',
    });
    expect(textOf(renderEmail(limitReached, 'en', 'North', UNSUBSCRIBE))).toContain(
      'North reached the limit of its plan for members (3).',
    );
    expect(renderEmail(limitReached, 'de', 'North', UNSUBSCRIBE).subject).toBe(
      'North: Grenze für members erreicht',
    );
    expect(renderEmail(limitReached, 'tr', 'North', UNSUBSCRIBE).subject).toBe(
      'North: sınıra ulaşıldı (members)',
    );
  });

  it('keeps the subject on one line, whatever the tenant name holds', () => {
    const separators = [
      '\r\n',
      '\n',
      '\r',
      String.fromCharCode(0x2028),
      String.fromCharCode(0x2029),
    ];
    for (const separator of separators) {
      const { subject } = renderEmail(
        planChanged,
        'en',
        `North${separator}Bcc: someone@example.test`,
        UNSUBSCRIBE,
      );
      expect(subject).toBe('North Bcc: someone@example.test: plan changed to standard');
    }
  });

  it('drops invisible format characters, which could make a subject read otherwise', () => {
    const marks = [0x200e, 0x200f, 0x061c, 0x200b, 0xfeff].map((code) => String.fromCharCode(code));
    expect(renderEmail(planChanged, 'en', `No${marks.join('')}rth`, UNSUBSCRIBE).subject).toBe(
      'North: plan changed to standard',
    );
    // U+202E (right-to-left override) and U+2066 (left-to-right isolate).
    const name = `North${String.fromCharCode(0x202e)}gpj.exe${String.fromCharCode(0x2066)}`;
    const content = renderEmail(planChanged, 'en', name, UNSUBSCRIBE);
    expect(content.subject).toBe('Northgpj.exe: plan changed to standard');
    expect(textOf(content)).toContain('The plan of Northgpj.exe changed');
  });
});

describe('the invitation email (docs/adr/0035)', () => {
  const invitation = {
    tenantName: 'North',
    acceptUrl: 'http://localhost:3000/invitations/accept?token=fictional-secret',
    expiresAt: new Date('2027-01-04T10:00:59.000Z'),
  };

  it('carries the link and when it expires, in each language', () => {
    const en = renderInvitationEmail(invitation, 'en');
    expect(en.subject).toBe('You are invited to North');
    expect(textOf(en)).toContain(invitation.acceptUrl);
    expect(textOf(en)).toContain('until 2027-01-04 10:00 (UTC)');
    const de = renderInvitationEmail(invitation, 'de');
    expect(de.subject).toBe('Einladung zu North');
    expect(textOf(de)).toContain(invitation.acceptUrl);
    expect(textOf(de)).toContain('bis 2027-01-04 10:00 (UTC)');
    const tr = renderInvitationEmail(invitation, 'tr');
    expect(tr.subject).toBe('Davet: North');
    expect(textOf(tr)).toContain(invitation.acceptUrl);
    expect(textOf(tr)).toContain('son geçerlilik: 2027-01-04 10:00 (UTC)');
  });

  it('keeps the subject on one line, without invisible format characters', () => {
    const { subject } = renderInvitationEmail(
      { ...invitation, tenantName: `North\r\nBcc: x@example.test${String.fromCharCode(0x202e)}` },
      'en',
    );
    expect(subject).toBe('You are invited to North Bcc: x@example.test');
  });
});

describe('the welcome email (docs/adr/0039)', () => {
  const welcome = (tenantName: string, locale: Locale) =>
    renderSystemEmail({ kind: 'welcome', params: { tenantName } }, locale);

  it('names the tenant and its owner, in each language, without a link', () => {
    const en = welcome('North', 'en');
    expect(en.subject).toBe('Welcome to North');
    expect(textOf(en)).toContain('North is ready, and you are its owner.');
    const de = welcome('North', 'de');
    expect(de.subject).toBe('Willkommen bei North');
    expect(textOf(de)).toContain('North ist bereit');
    const tr = welcome('North', 'tr');
    expect(tr.subject).toBe('Hoş geldiniz: North');
    expect(textOf(tr)).toContain('North hazır ve sahibi sizsiniz.');
    expect(`${textOf(en)}${textOf(de)}${textOf(tr)}`).not.toMatch(/https?:/);
  });

  it('keeps the subject on one line, without invisible format characters', () => {
    const { subject } = welcome(`North\r\nBcc: x@example.test${String.fromCharCode(0x202e)}`, 'en');
    expect(subject).toBe('Welcome to North Bcc: x@example.test');
  });
});

describe('the words (docs/adr/0054)', () => {
  it.each(LOCALES)('no email in %s says "tenant"', (locale) => {
    const emails = [
      renderEmail(planChanged, locale, 'North', UNSUBSCRIBE),
      renderEmail(limitReached, locale, 'North', UNSUBSCRIBE),
      renderInvitationEmail(
        { tenantName: 'North', acceptUrl: 'http://localhost:3000/x', expiresAt: NOW },
        locale,
      ),
      renderSystemEmail({ kind: 'welcome', params: { tenantName: 'North' } }, locale),
      ...(['two-factor-enabled', 'two-factor-disabled', 'recovery-codes-regenerated'] as const).map(
        (kind) => renderSystemEmail({ kind, params: {} }, locale),
      ),
    ].map((email) => `${email.subject} ${textOf(email)}`);
    for (const email of emails) expect(email).not.toMatch(/tenant|mandant|kiracı/i);
    expect(emails.join(' ')).toMatch(/workspace|Arbeitsbereich|çalışma alanı/);
  });
});

describe('the languages', () => {
  it("are the web app's, so every page language has its emails (apps/web/messages)", () => {
    // The web app's messages, one file per language. A copy that moves the web app changes this.
    const messages = path.join(import.meta.dirname, '..', '..', '..', 'apps', 'web', 'messages');
    if (!existsSync(messages)) throw new Error(`no web app messages at ${messages}`);
    const web = readdirSync(messages)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length));
    expect([...LOCALES].sort()).toEqual(web.sort());
  });
});
