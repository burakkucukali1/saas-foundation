// Domain: which change of how a user signs in is worth an email to them (docs/adr/0053).
import type { SystemEmailKind } from './system-email.ts';

/** One change of a user's second factor, as the identity provider recorded it. */
export interface AccountChange {
  /** The identity provider's id of the record, a UUID: one notice per record, however often read. */
  readonly id: string;
  /** Whose account it is. */
  readonly subject: string;
  readonly at: Date;
  readonly change: 'set' | 'removed';
  readonly factor: 'authenticator' | 'recovery-codes';
  /** The user's session at the identity provider: an app set up and the codes after it share it. */
  readonly session?: string;
}

export type SecurityNotice = Extract<
  SystemEmailKind,
  'two-factor-enabled' | 'two-factor-disabled' | 'recovery-codes-regenerated'
>;

/** Codes that come with a setup are made on the page after it: later than this, they are told. */
export const SETUP_MS = 10 * 60 * 1000;

/** The notice for a change, or none; `all` are the changes around it, oldest first. */
export function noticeOf(
  change: AccountChange,
  all: readonly AccountChange[],
): SecurityNotice | undefined {
  if (change.factor === 'authenticator') {
    return change.change === 'set' ? 'two-factor-enabled' : 'two-factor-disabled';
  }
  // Codes go when two-factor authentication is turned off, which has its own notice.
  if (change.change === 'removed') return undefined;
  return isPartOfSetup(change, all) ? undefined : 'recovery-codes-regenerated';
}

/**
 * Whether these codes are the ones that come with setting up an app, whose notice names them: the
 * first ones after it, within minutes and in the same session. Later codes replace them.
 */
function isPartOfSetup(codes: AccountChange, all: readonly AccountChange[]): boolean {
  const before = all
    .slice(
      0,
      all.findIndex((other) => other.id === codes.id),
    )
    .findLast((other) => other.subject === codes.subject && other.change === 'set');
  return (
    before?.factor === 'authenticator' &&
    before.session !== undefined &&
    before.session === codes.session &&
    codes.at.getTime() - before.at.getTime() <= SETUP_MS
  );
}
