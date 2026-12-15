import { describe, expect, it } from 'vitest';
import { blockDecision, planStop } from '../src/hooks/verify-on-stop.ts';

describe('planStop', () => {
  it('verifies when there are changes and no stop hook is active', () => {
    expect(planStop({ stopHookActive: false, hasChanges: true })).toEqual({ kind: 'verify' });
  });

  it('skips when nothing changed', () => {
    expect(planStop({ stopHookActive: false, hasChanges: false }).kind).toBe('skip');
  });

  it('skips when already continuing after a stop hook, preventing loops', () => {
    expect(planStop({ stopHookActive: true, hasChanges: true }).kind).toBe('skip');
  });
});

describe('blockDecision', () => {
  it('blocks with the tail of the verify output', () => {
    const output = Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\n');
    const decision = blockDecision(output, 5);
    expect(decision.decision).toBe('block');
    expect(decision.reason).toContain('line 199');
    expect(decision.reason).not.toContain('line 194');
  });
});
