// Application layer: the email that invites someone to a tenant (docs/adr/0035). Only the tenancy
// service asks for it, with its own identity (docs/adr/0034); the handler checks that. The email is
// sent while the caller waits and is never queued: its link holds the invitation's secret, which
// is stored nowhere on our side. What became of it is recorded without the address or the link
// (docs/adr/0048). When the provider does not take it, the caller learns so and withdraws the
// invitation.
import { renderInvitationEmail, type Invitation } from '../domain/invitation-email.ts';
import type { Locale } from '../domain/notification.ts';
import {
  describeSendError,
  EmailSendError,
  isRetryable,
  type EmailMessage,
  type EmailSender,
} from './email-sender.ts';
import type { DirectEmailLog } from './system-emails.ts';

/** The provider did not take the email (503). */
export class EmailUnavailableError extends Error {
  constructor(cause: unknown) {
    super('The email could not be sent.', { cause });
    this.name = 'EmailUnavailableError';
  }
}

export interface InvitationEmailRequest extends Invitation {
  readonly tenantId: string;
  readonly to: string;
  readonly locale: Locale;
}

/** The declared return type of invitationEmails, not a port: there is one implementation. */
export interface InvitationEmails {
  /** Resolves once the provider took the email; EmailUnavailableError otherwise. */
  send(request: InvitationEmailRequest): Promise<void>;
}

/** The pauses before the second and the third attempt, while the caller waits. */
export const DIRECT_RETRY_DELAYS_MS: readonly number[] = [500, 2000];

/**
 * No further attempt starts later than this after the first. The last one may take the sender's
 * whole deadline (at most 20 s), and the tenancy service waits 35 s: it must not withdraw an
 * invitation whose email still goes out.
 */
export const DIRECT_RETRY_WINDOW_MS = 10_000;

export interface InvitationEmailDependencies {
  readonly sender: EmailSender;
  readonly log: DirectEmailLog;
  readonly clock: () => Date;
  readonly newId: () => string;
  readonly sleep: (ms: number) => Promise<void>;
  /** Told when an email's outcome could not be recorded; the email's own result stands. */
  readonly onLogFailure: (error: unknown) => void;
}

type Result =
  | { readonly sent: true; readonly attempts: number }
  | { readonly sent: false; readonly attempts: number; readonly error: unknown };

export function invitationEmails(dependencies: InvitationEmailDependencies): InvitationEmails {
  const { sender, log, clock, newId, sleep, onLogFailure } = dependencies;

  /** Tries again after a short pause, while the error may pass and the caller still waits. */
  async function sendWithRetries(message: EmailMessage): Promise<Result> {
    const started = clock().getTime();
    for (let attempts = 1; ; attempts += 1) {
      try {
        await sender.send(message);
        return { sent: true, attempts };
      } catch (error) {
        const pause = DIRECT_RETRY_DELAYS_MS[attempts - 1];
        if (pause === undefined || !isRetryable(error)) return { sent: false, attempts, error };
        const asked = error instanceof EmailSendError ? (error.retryAfterMs ?? 0) : 0;
        const wait = Math.max(pause, asked);
        if (clock().getTime() + wait - started > DIRECT_RETRY_WINDOW_MS) {
          return { sent: false, attempts, error };
        }
        await sleep(wait);
      }
    }
  }

  return {
    async send(request) {
      const { tenantId, locale } = request;
      const id = newId();
      const content = renderInvitationEmail(request, locale);
      // Before sending: with the database down nothing is sent, so every email has its record.
      await log.start({ id, tenantId, kind: 'invitation', locale });
      const result = await sendWithRetries({
        to: request.to,
        content,
        idempotencyKey: `invitation/${id}`,
      });
      const { attempts } = result;
      try {
        await log.finish(
          id,
          result.sent
            ? { status: 'sent', attempts, at: clock() }
            : {
                status: 'failed',
                attempts,
                error: describeSendError(result.error),
                failure: isRetryable(result.error) ? 'exhausted' : 'permanent',
              },
        );
      } catch (error) {
        onLogFailure(error);
      }
      if (!result.sent) throw new EmailUnavailableError(result.error);
    },
  };
}
