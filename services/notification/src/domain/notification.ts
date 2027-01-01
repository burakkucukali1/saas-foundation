// Domain: what a tenant's members are told, and how an email of it is retried (docs/adr/0021). Pure
// values and functions; no I/O.

/** The languages notifications are written in; the web app's locales. */
export const LOCALES = ['en', 'de', 'tr'] as const;
export type Locale = (typeof LOCALES)[number];

/**
 * What a notification says, by kind. Each kind comes from one event type of another service; the
 * params are the event's facts that the text needs, nothing more.
 */
export interface NotificationParams {
  /** The tenant was put on another plan. */
  readonly 'plan-changed': { readonly plan: string; readonly previousPlan: string };
  /** A meter of the tenant reached its plan's limit. */
  readonly 'limit-reached': { readonly meter: string; readonly limit: number };
}

export type NotificationKind = keyof NotificationParams;

export const NOTIFICATION_KINDS: readonly NotificationKind[] = ['plan-changed', 'limit-reached'];

/** One notification of a tenant, as each of its kinds carries its own params. */
export type Notification = {
  readonly [K in NotificationKind]: {
    /** The id of the event it is of: one notification per event. */
    readonly id: string;
    readonly kind: K;
    readonly params: NotificationParams[K];
    readonly occurredAt: Date;
  };
}[NotificationKind];

/** A member's wish to get the tenant's notifications by email, at their verified address. */
export interface EmailSubscription {
  readonly subject: string;
  readonly address: string;
  readonly locale: Locale;
  readonly subscribedAt: Date;
}

/** How many notifications a page shows at most, and by default. */
export const PAGE_SIZE = { default: 20, max: 50 } as const;

/**
 * Attempts of one email, the first included. After the last failed one the delivery is `failed` and
 * stays for inspection; it is not tried again.
 */
export const MAX_ATTEMPTS = 5;

/** The first retry waits this long; every further one waits twice as long as the one before. */
export const FIRST_RETRY_DELAY_MS = 30_000;

/** The delay before the next attempt, after `attempts` failed ones (1 or more). */
export function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts, MAX_ATTEMPTS) - 1);
  return FIRST_RETRY_DELAY_MS * 2 ** exponent;
}

/**
 * Why an email was given up: `permanent`, the provider refused it for good (or it cannot be written);
 * `exhausted`, every attempt failed for a reason that might have passed.
 */
export type Failure = 'permanent' | 'exhausted';

/** What one attempt left of a delivery. */
export type DeliveryOutcome =
  | { readonly status: 'sent'; readonly attempts: number; readonly at: Date }
  | {
      readonly status: 'pending';
      readonly attempts: number;
      readonly nextAttemptAt: Date;
      readonly error: string;
    }
  | {
      readonly status: 'failed';
      readonly attempts: number;
      readonly error: string;
      readonly failure: Failure;
    };

/** The longest error text a delivery keeps. */
export const ERROR_MAX_LENGTH = 500;

/** The longest pause before a retry, whatever the provider asks for. */
export const MAX_RETRY_DELAY_MS = 3_600_000;

/**
 * The state after a failed attempt: tried again later, or given up, at once after an error that
 * will not pass, and otherwise after the last attempt. A longer pause the provider asked for is
 * kept, up to MAX_RETRY_DELAY_MS.
 */
export function afterFailure(
  previousAttempts: number,
  error: string,
  now: Date,
  options: { readonly retryable: boolean; readonly retryAfterMs?: number | undefined } = {
    retryable: true,
  },
): DeliveryOutcome {
  const attempts = previousAttempts + 1;
  const text = error.slice(0, ERROR_MAX_LENGTH);
  if (!options.retryable) {
    return { status: 'failed', attempts, error: text, failure: 'permanent' };
  }
  if (attempts >= MAX_ATTEMPTS) {
    return { status: 'failed', attempts, error: text, failure: 'exhausted' };
  }
  const delay = Math.min(
    Math.max(retryDelayMs(attempts), options.retryAfterMs ?? 0),
    MAX_RETRY_DELAY_MS,
  );
  return {
    status: 'pending',
    attempts,
    nextAttemptAt: new Date(now.getTime() + delay),
    error: text,
  };
}
