// Stop hook logic: run `pnpm verify` when the working tree has changes; on failure, keep Claude working once.

export type StopPlan =
  { readonly kind: 'skip'; readonly why: string } | { readonly kind: 'verify' };

export interface StopContext {
  /** True when Claude is already continuing because of a stop hook (documented Stop input field). */
  readonly stopHookActive: boolean;
  readonly hasChanges: boolean;
}

export function planStop(context: StopContext): StopPlan {
  // One automatic retry only: a second failure is reported by Claude to the user instead of looping.
  if (context.stopHookActive) return { kind: 'skip', why: 'already continuing after a stop hook' };
  if (!context.hasChanges) return { kind: 'skip', why: 'no working-tree changes' };
  return { kind: 'verify' };
}

export function blockDecision(
  verifyOutput: string,
  maxLines = 80,
): {
  decision: 'block';
  reason: string;
} {
  const tail = verifyOutput.trimEnd().split(/\r?\n/).slice(-maxLines).join('\n');
  return {
    decision: 'block',
    reason: `pnpm verify failed. Fix the problems below, or report the failure to the user without claiming success.\n${tail}`,
  };
}
