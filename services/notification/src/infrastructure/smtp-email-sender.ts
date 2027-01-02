// Infrastructure: the email channel over SMTP (nodemailer). Locally the mail server is Mailpit, which
// catches every message (infra/compose.yaml); a product without Resend sets SMTP_URL to its relay.
import { renderEmailLayout, type EmailBrand } from '@workspace/email-layout';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { EmailSendError, type EmailSender } from '../application/email-sender.ts';
import { unsubscribeHeaders } from './unsubscribe-headers.ts';

export interface SmtpOptions {
  /** `smtp://host:port` or `smtps://host:port`. */
  readonly url: string;
  /**
   * Refuse an `smtp://` server that does not switch to TLS (STARTTLS), rather than log in or send
   * in clear text when the offer was stripped. Off only for a local server without TLS (Mailpit).
   */
  readonly requireTls: boolean;
  /** The sender address of every email. */
  readonly from: string;
  readonly brand: EmailBrand;
  /** How long a connection, greeting or message may take; 10 s by default. */
  readonly timeoutMs?: number;
  /** SMTP_DEADLINE_MS by default. */
  readonly deadlineMs?: number;
}

/**
 * The longest one send may take in all: the timeouts above are per step, and a slow server could add
 * them up past the database's limit for the transaction that holds the email (60 s), or past the
 * time the tenancy service waits for an invitation.
 */
export const SMTP_DEADLINE_MS = 20_000;

export interface SmtpEmailSender extends EmailSender {
  close(): void;
}

/** What nodemailer's errors carry: a code of its own, and the server's reply code if it replied. */
const smtpError = z.object({
  code: z.string().max(40).optional(),
  responseCode: z.number().int().optional(),
});

/** Errors of the configuration, not of the email: once it is fixed, the emails are sent. */
const CONFIGURATION_ERRORS: ReadonlySet<string> = new Set(['EAUTH', 'ETLS']);

/**
 * An SMTP reply of 5xx is permanent (RFC 5321, 4.2.1), except to the login or to STARTTLS. 4xx and
 * a connection that fails may pass.
 */
function sendError(error: unknown): EmailSendError {
  const parsed = smtpError.safeParse(error).data;
  const code = parsed?.code ?? 'ESMTP';
  const reply = parsed?.responseCode;
  const refused =
    reply !== undefined && reply >= 500 && reply <= 599 && !CONFIGURATION_ERRORS.has(code);
  return new EmailSendError(reply === undefined ? code : `${code} ${String(reply)}`, {
    retryable: !refused,
  });
}

/** The send's result, or a failure once the deadline passes; a late result is ignored. */
async function withDeadline(sending: Promise<unknown>, deadlineMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('The send took too long.'), { code: 'EDEADLINE' }));
    }, deadlineMs);
  });
  try {
    await Promise.race([sending, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export function smtpEmailSender(options: SmtpOptions): SmtpEmailSender {
  const timeout = options.timeoutMs ?? 10_000;
  const transport = nodemailer.createTransport({
    url: options.url,
    requireTLS: options.requireTls,
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    // No message or address in the logs (docs/adr/0021: logs carry no personal data).
    logger: false,
    debug: false,
  });
  return {
    async send(message) {
      const { html, text } = renderEmailLayout(message.content, options.brand);
      try {
        const sending = transport.sendMail({
          from: { name: options.brand.productName, address: options.from },
          to: message.to,
          subject: message.content.subject,
          text,
          html,
          textEncoding: 'quoted-printable',
          headers: unsubscribeHeaders(message.unsubscribeUrl),
        });
        await withDeadline(sending, options.deadlineMs ?? SMTP_DEADLINE_MS);
      } catch (error) {
        throw sendError(error);
      }
    },
    close() {
      transport.close();
    },
  };
}
