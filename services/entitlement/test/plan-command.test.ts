import { describe, expect, it } from 'vitest';
import { parsePlanCommand, UsageError } from '../src/presentation/cli/plan-command.ts';

const TENANT = '0A0A0A0A-0000-4000-8000-00000000000A';

describe('the plan command line', () => {
  it('reads plan assign with a tenant id and a plan', () => {
    expect(parsePlanCommand(['plan', 'assign', '--tenant', TENANT, '--plan', 'standard'])).toEqual({
      tenantId: TENANT.toLowerCase(),
      plan: 'standard',
    });
  });

  it.each([
    [['plan', 'assign', '--plan', 'standard']],
    [['plan', 'assign', '--tenant', TENANT]],
    [['plan', 'remove', '--tenant', TENANT, '--plan', 'free']],
    [['plan', 'assign', 'now', '--tenant', TENANT, '--plan', 'free']],
    [['plan', 'assign', '--tenant', TENANT, '--plan', 'free', '--force']],
    [['plan', 'assign', '--tenant', 'north', '--plan', 'free']],
    [['plan', 'assign', '--tenant', '--plan', 'free']],
  ])('refuses %j with the usage', (args) => {
    expect(() => parsePlanCommand(args)).toThrow(UsageError);
    expect(() => parsePlanCommand(args)).toThrow(/Usage: plan assign/);
  });
});
