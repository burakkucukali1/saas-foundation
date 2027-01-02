// Domain: what an email says, and in which language (docs/adr/0048). Its look is not decided here:
// the adapters put it into the one shared layout. Every value is plain text, so none can become
// markup. Pure values and functions; no I/O.
import type { Locale } from './notification.ts';

export interface EmailContent {
  readonly locale: Locale;
  readonly subject: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  /** One button; `hint` introduces the same link in full. */
  readonly action?: { readonly label: string; readonly url: string; readonly hint: string };
  /** Said after the button, such as when to ignore the email. */
  readonly closing?: readonly string[];
  /** Why the reader gets this email. */
  readonly footer: string;
  /** A link after the footer, such as to get no more of these emails. */
  readonly footerLink?: { readonly label: string; readonly url: string };
}

/** What a template writes; the language is added when it is rendered. */
export type EmailText = Omit<EmailContent, 'locale'>;

/**
 * Line breaks would let a value start new mail headers in the subject; they never get there. Nor
 * do invisible format characters (\p{Cf}: bidirectional controls and marks, zero-width spaces), which
 * could make a subject read as something else.
 */
export function oneLine(value: string): string {
  return value.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\p{Cf}/gu, '');
}

/** The content of a template in a language, its subject safe as a mail header. */
export function emailContent(locale: Locale, text: EmailText): EmailContent {
  return { ...text, locale, subject: oneLine(text.subject) };
}
