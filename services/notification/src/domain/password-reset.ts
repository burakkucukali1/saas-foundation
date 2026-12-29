// Domain: how often one user may have a password reset email sent (docs/adr/0050). Each request sends
// a real email, so an impatient viewer, or someone else in an open session, must not fill an inbox.

/** The shortest time between two emails to one user. */
export const RESET_PAUSE_MS = 60_000;

/** The time the daily limit looks back over. */
export const RESET_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The most emails one user gets within the window. */
export const RESETS_PER_WINDOW = 5;

export type ResetAdmission = 'admitted' | 'too-soon' | 'daily-limit';

/**
 * Whether another email may be sent at `now`, after those of `earlier`: the times of the emails sent
 * or under way, which includes those whose outcome is unknown. An email that certainly did not go out
 * does not count.
 */
export function admitReset(earlier: readonly Date[], now: Date): ResetAdmission {
  const ages = earlier.map((at) => now.getTime() - at.getTime());
  if (ages.filter((age) => age < RESET_WINDOW_MS).length >= RESETS_PER_WINDOW) return 'daily-limit';
  return ages.some((age) => age < RESET_PAUSE_MS) ? 'too-soon' : 'admitted';
}
