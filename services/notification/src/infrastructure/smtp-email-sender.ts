// Infrastructure: the email channel over SMTP (nodemailer). Locally the mail server is Mailpit, which
// catches every message (infra/compose.yaml); a product sets SMTP_URL to its provider's relay.
import nodemailer from 'nodemailer';
import type { EmailSender } from '../application/notifications.ts';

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
  /** How long a connection, greeting or message may take; 10 s by default. */
  readonly timeoutMs?: number;
}

export interface SmtpEmailSender extends EmailSender {
  close(): void;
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
      await transport.sendMail({
        from: options.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        // Messages are plain text; nothing the service did not write becomes markup.
        textEncoding: 'quoted-printable',
      });
    },
    close() {
      transport.close();
    },
  };
}
