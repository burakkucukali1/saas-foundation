// Application layer: the platform's own emails to one person (docs/adr/0048): queued here, sent by
// the dispatcher, with their state kept. None of them holds a secret. An email that does (the
// invitation) is never queued: invitation-emails.ts sends it while the caller waits, and only
// what became of it is recorded (DirectEmailLog).
import type { DeliveryOutcome, Locale } from '../domain/notification.ts';
import { renderSystemEmail, type SystemEmail } from '../domain/system-email.ts';
import {
  dispatchQueue,
  type DispatchReport,
  type EmailQueue,
  type EmailSender,
} from './email-sender.ts';

export interface SystemEmailRequest {
  /** The tenant it is about; none for a notice about the reader's own account. */
  readonly tenantId?: string;
  readonly to: string;
  readonly locale: Locale;
  readonly email: SystemEmail;
}

/** What the dispatcher needs of a due system email to send it. */
export interface DueSystemEmail {
  readonly id: string;
  readonly to: string;
  readonly locale: Locale;
  readonly email: SystemEmail;
  /** Attempts so far. */
  readonly attempts: number;
}

/** Port: the system emails waiting to be sent. Two implementations: PostgreSQL and in memory. */
export interface SystemEmailQueue extends EmailQueue<string, DueSystemEmail> {
  /** Stores the email as queued, due at `at`. */
  add(id: string, request: SystemEmailRequest, at: Date): Promise<void>;
}

/**
 * Port: what became of an email that is sent at once and never queued, because its link is a
 * secret. It takes neither the address nor the link. Two implementations, as the queue.
 */
export interface DirectEmailLog {
  start(entry: {
    readonly id: string;
    readonly tenantId: string;
    readonly kind: 'invitation';
    readonly locale: Locale;
  }): Promise<void>;
  finish(id: string, outcome: Exclude<DeliveryOutcome, { status: 'pending' }>): Promise<void>;
}

/** The declared return type of systemEmails, not a port: there is one implementation. */
export interface SystemEmails {
  /** Resolves once the email is stored; the dispatcher sends it. */
  queue(request: SystemEmailRequest): Promise<void>;
}

export function systemEmails(dependencies: {
  readonly queue: SystemEmailQueue;
  readonly clock: () => Date;
  readonly newId: () => string;
}): SystemEmails {
  const { queue, clock, newId } = dependencies;
  return { queue: (request) => queue.add(newId(), request, clock()) };
}

/** One round of the dispatcher over the system emails. */
export function dispatchSystemEmails(dependencies: {
  readonly queue: SystemEmailQueue;
  readonly sender: EmailSender;
  readonly clock: () => Date;
}): Promise<DispatchReport> {
  return dispatchQueue({
    ...dependencies,
    message: (due) => ({
      to: due.to,
      content: renderSystemEmail(due.email, due.locale),
      idempotencyKey: `system-email/${due.id}`,
      // None of these emails holds a secret or a link that is used up (domain/system-email.ts).
      repeatable: true,
    }),
  });
}
