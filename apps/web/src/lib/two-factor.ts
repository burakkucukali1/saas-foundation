import { z } from 'zod';

// Two-factor authentication as the app sees it (docs/adr/0053). Keycloak keeps the secrets and shows
// them on its own pages; the app shows the state, turns it off, and sends the user to those pages.

/** What the app sends the user to Keycloak for. */
export const TWO_FACTOR_ACTIONS = ['setup', 'recovery-codes', 'confirm'] as const;
export const twoFactorActionSchema = z.enum(TWO_FACTOR_ACTIONS);
export type TwoFactorAction = z.infer<typeof twoFactorActionSchema>;

/** The query parameter that tells the security page how the visit to Keycloak ended. */
export const TWO_FACTOR_RESULT = 'two-factor';
export const twoFactorResultSchema = z.enum([
  'set-up',
  'setup-cancelled',
  'codes-renewed',
  'codes-cancelled',
  'confirmed',
  'failed',
]);
export type TwoFactorResult = z.infer<typeof twoFactorResultSchema>;

/**
 * How a visit ended, from the `kc_action_status` Keycloak adds to the way back. It chooses a message
 * and nothing else: the page reads the real state from Keycloak.
 */
export function twoFactorResult(action: TwoFactorAction, status: string | null): TwoFactorResult {
  if (action === 'confirm') return 'confirmed';
  if (status === 'success') return action === 'setup' ? 'set-up' : 'codes-renewed';
  if (status === 'cancelled') return action === 'setup' ? 'setup-cancelled' : 'codes-cancelled';
  return 'failed';
}

/** A path on this site with the result added. */
export function withTwoFactorResult(path: string, result: TwoFactorResult): string {
  const url = new URL(path, 'http://return-to.invalid');
  url.searchParams.set(TWO_FACTOR_RESULT, result);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The address that starts an action and comes back to `returnTo`. */
export function twoFactorAddress(action: TwoFactorAction, returnTo: string): string {
  return `/auth/two-factor?${new URLSearchParams({ action, returnTo }).toString()}`;
}

export interface RecoveryCodes {
  readonly remaining: number;
  readonly total: number;
}

export interface TwoFactorStatus {
  readonly enabled: boolean;
  /** Undefined when there are none. */
  readonly recoveryCodes: RecoveryCodes | undefined;
  /** Whether the last sign-in is recent enough to turn it off without another one. */
  readonly signedInRecently: boolean;
}

/** With this many codes left or fewer, the page asks for new ones. */
export const FEW_RECOVERY_CODES = 3;

/** How old a sign-in may be for turning two-factor off: as long as Keycloak allows for its pages. */
export const RECENT_SIGN_IN_S = 5 * 60;

/** The problem code of an action that needs a newer sign-in. */
export const SIGN_IN_AGAIN = 'sign-in-again';
