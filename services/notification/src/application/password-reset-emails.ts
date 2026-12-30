// Application layer: the signed-in user asks for an email to choose a new password (docs/adr/0050).
// The identity provider makes the link and sends the email itself, through the same mail provider as
// this service (docs/adr/0048): no link, token or password ever reaches us. This service decides
// whether another one may go out, and records what became of it.
import type { DeliveryOutcome, Locale } from '../domain/notification.ts';
import { admitReset, RESET_WINDOW_MS, type ResetAdmission } from '../domain/password-reset.ts';

type Refusal = Exclude<ResetAdmission, 'admitted'>;
type Outcome = Exclude<DeliveryOutcome, { status: 'pending' }>;

/** The identity provider did not send the email (503). */
export class PasswordResetUnavailableError extends Error {
  constructor(cause: unknown) {
    super('The password reset email could not be sent.', { cause });
    this.name = 'PasswordResetUnavailableError';
  }
}

/**
 * Thrown by the sender when the email certainly did not go out. Any other failure, such as no answer
 * in time, leaves that open, and the email then counts as one that did.
 */
export class PasswordResetNotSentError extends Error {
  override readonly name: string = 'PasswordResetNotSentError';
}

/** The user asked too often (429). */
export class PasswordResetLimitError extends Error {
  readonly limit: Refusal;

  constructor(limit: Refusal) {
    super('Too many password reset emails were asked for.');
    this.name = 'PasswordResetLimitError';
    this.limit = limit;
  }
}

/** The account has no verified address, and a reset link goes to no other (422). */
export class NoAddressForResetError extends Error {
  constructor() {
    super('Your account has no verified email address.');
    this.name = 'NoAddressForResetError';
  }
}

/**
 * Port: has the identity provider email a user the link to choose a new password. Two
 * implementations: Keycloak, and the tests' own.
 */
export interface PasswordResetSender {
  /** Throws PasswordResetNotSentError when no email went out, anything else when that is unknown. */
  send(subject: string): Promise<void>;
}

/** Port: the emails asked for before, and what became of them. PostgreSQL and in memory. */
export interface PasswordResetLog {
  /**
   * Records the email as under way if `decide` admits it after the user's earlier ones since
   * `since` that did not fail. Two requests of one user at the same time are decided one after the
   * other.
   */
  admit(
    entry: {
      readonly id: string;
      readonly subject: string;
      readonly locale: Locale;
      readonly at: Date;
      readonly since: Date;
    },
    decide: (earlier: readonly Date[]) => ResetAdmission,
  ): Promise<ResetAdmission>;
  finish(id: string, outcome: Outcome): Promise<void>;
}

export interface PasswordResetRequest {
  /** The user of the verified token: nobody can ask for someone else. */
  readonly subject: string;
  /** Whether the token names a verified address of the user. */
  readonly hasVerifiedEmail: boolean;
  /** The language the user reads the app in; Keycloak takes the email's from the account. */
  readonly locale: Locale;
}

/** The declared return type of passwordResetEmails, not a port: there is one implementation. */
export interface PasswordResetEmails {
  request(request: PasswordResetRequest): Promise<void>;
}

export function passwordResetEmails(dependencies: {
  readonly sender: PasswordResetSender;
  readonly log: PasswordResetLog;
  readonly clock: () => Date;
  readonly newId: () => string;
  /** Told when an email's outcome could not be recorded; the email's own result stands. */
  readonly onLogFailure: (error: unknown) => void;
}): PasswordResetEmails {
  const { sender, log, clock, newId, onLogFailure } = dependencies;

  async function record(id: string, outcome: Outcome): Promise<void> {
    try {
      await log.finish(id, outcome);
    } catch (error) {
      onLogFailure(error);
    }
  }

  return {
    async request({ subject, hasVerifiedEmail, locale }) {
      if (!hasVerifiedEmail) throw new NoAddressForResetError();
      const id = newId();
      const at = clock();
      const since = new Date(at.getTime() - RESET_WINDOW_MS);
      const admission = await log.admit({ id, subject, locale, at, since }, (earlier) =>
        admitReset(earlier, at),
      );
      if (admission !== 'admitted') throw new PasswordResetLimitError(admission);
      try {
        await sender.send(subject);
      } catch (error) {
        // Not tried again: the user is there, sees it, and can press the button once more.
        // An unknown outcome stays under way, which counts towards the limits.
        if (error instanceof PasswordResetNotSentError) {
          await record(id, {
            status: 'failed',
            attempts: 1,
            error: error.name,
            failure: 'exhausted',
          });
        }
        throw new PasswordResetUnavailableError(error);
      }
      await record(id, { status: 'sent', attempts: 1, at: clock() });
    },
  };
}
