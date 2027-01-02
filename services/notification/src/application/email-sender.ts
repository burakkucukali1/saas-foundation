// Application layer: the port for an email provider, and the sending of queued emails
// (docs/adr/0048). Switching provider is a new adapter: nothing here or further in names one.
import { z } from 'zod';
import type { EmailContent } from '../domain/email.ts';
import { afterFailure, type DeliveryOutcome } from '../domain/notification.ts';

export interface EmailMessage {
  readonly to: string;
  readonly content: EmailContent;
  /**
   * The same for every attempt of one email, so that a provider that supports it sends the email
   * once even when its first answer was lost.
   */
  readonly idempotencyKey: string;
  /**
   * Getting it twice does no harm: it informs and holds nothing that is used up. Only then may an
   * email whose text changed since its last attempt go out under a new key (docs/adr/0070).
   */
  readonly repeatable?: boolean;
  /**
   * Where a mail client's own "unsubscribe" posts to, with one click and no login (RFC 8058). Only for
   * emails someone asked for; an email about an account or its security has none.
   */
  readonly unsubscribeUrl?: string;
}

/** Port for an email provider. Three implementations: Resend, SMTP and in memory (tests). */
export interface EmailSender {
  /** Resolves once the provider accepted the message; rejects with EmailSendError otherwise. */
  send(message: EmailMessage): Promise<void>;
}

/**
 * The provider did not take the email. `code` is the provider's error code, never its message,
 * which may hold an address. A permanent error (a refused address) is not worth another attempt.
 */
export class EmailSendError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  /** How long the provider asks to wait. */
  readonly retryAfterMs: number | undefined;

  constructor(
    code: string,
    options: { readonly retryable: boolean; readonly retryAfterMs?: number | undefined },
  ) {
    super(`The email provider did not take the email (${code}).`);
    this.name = 'EmailSendError';
    this.code = code;
    this.retryable = options.retryable;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** Why a send failed, short and without the message: an error text is stored with the delivery. */
const errorText = z
  .object({ code: z.string().max(60).optional(), name: z.string().max(60) })
  .transform(({ code, name }) => (code === undefined ? name : `${name} (${code})`));

export function describeSendError(error: unknown): string {
  const parsed = errorText.safeParse(error);
  return parsed.success ? parsed.data : 'send failed';
}

/** An error no adapter classified is tried again: it is more likely an outage than a bad address. */
export function isRetryable(error: unknown): boolean {
  return !(error instanceof EmailSendError) || error.retryable;
}

/** The error text of an email that could not be written (a bug): it is not tried again. */
export const RENDER_FAILED = 'render failed';

/** Sends one queued email and says what became of it; never rejects. */
async function attemptSend(
  sender: EmailSender,
  attempts: number,
  message: () => EmailMessage,
  clock: () => Date,
): Promise<DeliveryOutcome> {
  let rendered: EmailMessage;
  try {
    rendered = message();
  } catch {
    return { status: 'failed', attempts, error: RENDER_FAILED, failure: 'permanent' };
  }
  try {
    await sender.send(rendered);
    return { status: 'sent', attempts: attempts + 1, at: clock() };
  } catch (error) {
    return afterFailure(attempts, describeSendError(error), clock(), {
      retryable: isRetryable(error),
      retryAfterMs: error instanceof EmailSendError ? error.retryAfterMs : undefined,
    });
  }
}

/** How many due emails of one queue a round of the dispatcher takes at most. */
export const DISPATCH_BATCH = 20;

/**
 * Port for emails waiting to be sent. `attempt` locks the email for the time of `work` and stores
 * its outcome; it skips one that another dispatcher holds or that is no longer due.
 */
export interface EmailQueue<Ref, Due> {
  due(limit: number, now: Date): Promise<Ref[]>;
  attempt(
    ref: Ref,
    now: Date,
    work: (email: Due) => Promise<DeliveryOutcome>,
  ): Promise<DeliveryOutcome | 'skipped'>;
}

export interface DispatchReport {
  readonly sent: number;
  readonly retrying: number;
  readonly failed: number;
  /** Emails whose attempt could not be made or stored (the database); tried in a later round. */
  readonly errors: number;
}

/**
 * One round over one queue: sends the emails that are due, each once at most, and stores what
 * became of each. An email the provider accepted but whose outcome could not be stored is sent
 * again in a later round: delivery is at least once (docs/adr/0021). One email that cannot be
 * attempted never holds up the others of the round.
 */
export async function dispatchQueue<Ref, Due extends { readonly attempts: number }>(options: {
  readonly queue: EmailQueue<Ref, Due>;
  readonly sender: EmailSender;
  readonly clock: () => Date;
  readonly message: (email: Due) => EmailMessage;
}): Promise<DispatchReport> {
  const { queue, sender, clock, message } = options;
  const counts = { sent: 0, retrying: 0, failed: 0, errors: 0 };
  for (const ref of await queue.due(DISPATCH_BATCH, clock())) {
    let outcome: DeliveryOutcome | 'skipped';
    try {
      outcome = await queue.attempt(ref, clock(), (email) =>
        attemptSend(sender, email.attempts, () => message(email), clock),
      );
    } catch {
      counts.errors += 1;
      continue;
    }
    if (outcome === 'skipped') continue;
    if (outcome.status === 'sent') counts.sent += 1;
    else if (outcome.status === 'pending') counts.retrying += 1;
    else counts.failed += 1;
  }
  return counts;
}
