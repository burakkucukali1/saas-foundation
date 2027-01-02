import { createServer, type Server } from 'node:net';
import { startTestMailpit, type TestMailpit } from '@workspace/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EmailMessage } from '../src/application/email-sender.ts';
import { renderEmail } from '../src/domain/templates.ts';
import { smtpEmailSender } from '../src/infrastructure/smtp-email-sender.ts';
import { TEST_BRAND } from '../test/support/rendered.ts';

// The SMTP channel against Mailpit, the mail catcher of the local infrastructure (same image).

const HELLO: EmailMessage = {
  to: 'alice@example.test',
  idempotencyKey: 'hello',
  content: {
    locale: 'en',
    subject: 'Hello',
    heading: 'Hello',
    paragraphs: ['Hello'],
    footer: 'Hi',
  },
};

/** As long as a real one, so that a folded header would show. */
const UNSUBSCRIBE_URL = `https://app.example.test/api/unsubscribe?token=${'x'.repeat(220)}`;

let mailpit: TestMailpit | undefined;

function catcher(): TestMailpit {
  if (mailpit === undefined) throw new Error('Mailpit did not start');
  return mailpit;
}

beforeAll(async () => {
  mailpit = await startTestMailpit();
});

afterAll(async () => {
  await mailpit?.stop();
});

describe('smtpEmailSender', () => {
  it('delivers the email as HTML and plain text from the configured sender', async () => {
    await catcher().clear();
    // Mailpit offers no TLS, as the local scripts configure it.
    const sender = smtpEmailSender({
      url: catcher().smtpUrl,
      requireTls: false,
      from: 'notifications@example.test',
      brand: TEST_BRAND,
    });
    try {
      const content = renderEmail(
        {
          id: '0f000000-0000-4000-8000-000000000001',
          kind: 'plan-changed',
          params: { plan: 'standard', previousPlan: 'free' },
          occurredAt: new Date('2026-12-19T10:00:00.000Z'),
        },
        'de',
        'Nördlich GmbH',
        'https://app.example.test/unsubscribe?token=fictional',
      );
      await sender.send({
        to: 'alice@example.test',
        content,
        idempotencyKey: 'test',
        unsubscribeUrl: UNSUBSCRIBE_URL,
      });
    } finally {
      sender.close();
    }
    const messages = await catcher().messages();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      from: 'notifications@example.test',
      fromName: TEST_BRAND.productName,
      to: ['alice@example.test'],
      // Non-ASCII text survives the way through SMTP.
      subject: 'Nördlich GmbH: Tarif auf standard geändert',
      listUnsubscribe: { header: `<${UNSUBSCRIBE_URL}>`, post: 'List-Unsubscribe=One-Click' },
    });
    const sentence = 'Der Tarif von Nördlich GmbH wurde von free auf standard geändert.';
    expect(messages[0]?.text).toContain(sentence);
    expect(messages[0]?.html).toContain('<html lang="de">');
    expect(messages[0]?.html).toContain(sentence);
  });

  it('sends an email without a way to stop it without the headers for one', async () => {
    await catcher().clear();
    const sender = smtpEmailSender({
      url: catcher().smtpUrl,
      requireTls: false,
      from: 'notifications@example.test',
      brand: TEST_BRAND,
    });
    try {
      await sender.send(HELLO);
    } finally {
      sender.close();
    }
    expect(await catcher().messages()).toMatchObject([
      { subject: 'Hello', listUnsubscribe: { header: '', post: '' } },
    ]);
  });

  it('refuses to send in clear text to a server without TLS when TLS is required', async () => {
    await catcher().clear();
    const sender = smtpEmailSender({
      url: catcher().smtpUrl,
      requireTls: true,
      from: 'notifications@example.test',
      brand: TEST_BRAND,
    });
    try {
      // Mailpit answers but offers no STARTTLS: nodemailer refuses before it sends anything.
      await expect(sender.send(HELLO)).rejects.toMatchObject({
        code: expect.stringMatching(/^ETLS/) as string,
        // The configuration is wrong, not the email: it must not be given up.
        retryable: true,
      });
    } finally {
      sender.close();
    }
    expect(await catcher().messages()).toEqual([]);
  });

  it('throws when no mail server answers, so the delivery is tried again', async () => {
    // A port that accepts connections and never greets: the sender gives up after its timeout.
    const silent: Server = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const address = silent.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const sender = smtpEmailSender({
      url: `smtp://127.0.0.1:${String(port)}`,
      requireTls: true,
      from: 'notifications@example.test',
      brand: TEST_BRAND,
      timeoutMs: 500,
    });
    try {
      // The code is what the delivery keeps (application/notifications.ts describe).
      await expect(sender.send(HELLO)).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    } finally {
      sender.close();
      silent.close();
    }
  });
});
