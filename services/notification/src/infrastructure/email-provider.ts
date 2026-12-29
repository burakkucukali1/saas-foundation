// Infrastructure: the one place that turns the configured provider into the EmailSender the use
// cases get (docs/adr/0048). A new provider is a new adapter and a new case here and in config.ts.
import type { EmailBrand } from '@workspace/email-layout';
import type { EmailSender } from '../application/email-sender.ts';
import { resendEmailSender } from './resend-email-sender.ts';
import { smtpEmailSender } from './smtp-email-sender.ts';

/** The configured provider with its settings; the Resend key is a secret, never log it. */
export type EmailProvider =
  | { readonly name: 'resend'; readonly apiKey: string }
  | { readonly name: 'smtp'; readonly url: string; readonly requireTls: boolean };

/** What every provider needs. */
export interface EmailIdentity {
  /** The sender address of every email. */
  readonly from: string;
  readonly brand: EmailBrand;
}

export interface ClosableEmailSender extends EmailSender {
  close(): void;
}

export function createEmailSender(
  provider: EmailProvider,
  identity: EmailIdentity,
): ClosableEmailSender {
  switch (provider.name) {
    case 'resend':
      return resendEmailSender({ apiKey: provider.apiKey, ...identity });
    case 'smtp':
      return smtpEmailSender({ url: provider.url, requireTls: provider.requireTls, ...identity });
  }
}
