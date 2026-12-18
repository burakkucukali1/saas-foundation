// Domain rules of usage: pure functions, no I/O. The application layer reads the current value and
// the plan, these decide, and the store writes the outcome in the same transaction (docs/adr/0019).
import type { Limit } from './catalog.ts';

/** The largest quantity one recording may add: keeps sums far below Number.MAX_SAFE_INTEGER. */
export const MAX_QUANTITY = 1_000_000;

export type Consumption =
  | {
      readonly kind: 'granted';
      readonly used: number;
      /** This recording made the usage reach the limit (it was below it before). */
      readonly reachedLimit: boolean;
    }
  | { readonly kind: 'exceeded'; readonly used: number; readonly limit: number };

export class UsageRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageRuleError';
  }
}

/**
 * Records `quantity` on top of `used` when the limit allows all of it; otherwise nothing is recorded
 * (no partial grants). An unlimited meter always grants.
 */
export function consume(used: number, quantity: number, limit: Limit): Consumption {
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    throw new UsageRuleError(
      `The quantity must be a whole number from 1 to ${String(MAX_QUANTITY)}.`,
    );
  }
  const after = used + quantity;
  if (!Number.isSafeInteger(after)) {
    throw new UsageRuleError('The usage would pass the largest amount this service can count.');
  }
  if (limit === null) return { kind: 'granted', used: after, reachedLimit: false };
  if (after > limit) return { kind: 'exceeded', used, limit };
  return { kind: 'granted', used: after, reachedLimit: used < limit && after >= limit };
}

/** A gauge's new value reached its limit, coming from below (members added past it count once). */
export function gaugeReachedLimit(before: number, after: number, limit: Limit): boolean {
  return limit !== null && before < limit && after >= limit;
}

/**
 * A plan change made the usage reach the new limit: at or above it now, and below the old one (or
 * the old one was unlimited). A tenant over its limit before stays without a second report.
 */
export function planChangeReachedLimit(used: number, oldLimit: Limit, newLimit: Limit): boolean {
  return newLimit !== null && used >= newLimit && (oldLimit === null || used < oldLimit);
}

/** The first day (UTC) of the calendar month that `at` falls in, as `YYYY-MM-DD`. */
export function monthlyPeriodStart(at: Date): string {
  const month = String(at.getUTCMonth() + 1).padStart(2, '0');
  return `${String(at.getUTCFullYear())}-${month}-01`;
}
