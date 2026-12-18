// The operator CLI's command line (src/cli.ts): `plan assign`, parsed strictly. Unknown options,
// missing values and extra words are refused, so a typo never puts a tenant on another plan.
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { PLAN_KEYS } from '../../domain/catalog.ts';

export const USAGE = `Usage: plan assign --tenant <tenant id> --plan <${PLAN_KEYS.join('|')}>`;

export class UsageError extends Error {
  constructor(problem: string) {
    super(`${problem}\n${USAGE}`);
    this.name = 'UsageError';
  }
}

export interface PlanCommand {
  readonly tenantId: string;
  /** Checked against the catalog by the use case (UnknownPlanError). */
  readonly plan: string;
}

/** Parses the arguments after the script's name; throws UsageError. */
export function parsePlanCommand(args: readonly string[]): PlanCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: true,
      options: { tenant: { type: 'string' }, plan: { type: 'string' } },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : 'Invalid arguments.');
  }
  const { positionals, values } = parsed;
  if (positionals.join(' ') !== 'plan assign') {
    throw new UsageError('The only command is `plan assign`.');
  }
  const { tenant, plan } = values;
  if (tenant === undefined || plan === undefined) {
    throw new UsageError('--tenant and --plan are required.');
  }
  if (!z.uuid().safeParse(tenant).success) throw new UsageError('--tenant must be a tenant id.');
  return { tenantId: tenant.toLowerCase(), plan };
}
