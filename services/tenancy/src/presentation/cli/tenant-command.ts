// The provisioning CLI's command line (src/cli.ts): `tenant create`, parsed strictly. Unknown options,
// missing values and extra words are refused, so a typo never provisions something else.
import { parseArgs } from 'node:util';
import { subjectSchema } from '@workspace/contracts';
import type { ProvisioningRequest } from '../../domain/provisioning.ts';
import { PLACEMENTS, type Placement } from '../../domain/tenant.ts';

export const USAGE =
  'Usage: tenant create --slug <slug> --name <name> --owner <user id> [--placement pool|silo]';

export class UsageError extends Error {
  constructor(problem: string) {
    super(`${problem}\n${USAGE}`);
    this.name = 'UsageError';
  }
}

function isPlacement(value: string): value is Placement {
  return PLACEMENTS.some((placement) => placement === value);
}

/** Parses the arguments after the script's name; throws UsageError. */
export function parseTenantCommand(args: readonly string[]): ProvisioningRequest {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: true,
      options: {
        slug: { type: 'string' },
        name: { type: 'string' },
        owner: { type: 'string' },
        placement: { type: 'string', default: 'pool' },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : 'Invalid arguments.');
  }
  const { positionals, values } = parsed;
  if (positionals.join(' ') !== 'tenant create') {
    throw new UsageError('The only command is `tenant create`.');
  }
  const { slug, name, owner, placement } = values;
  if (slug === undefined || name === undefined || owner === undefined) {
    throw new UsageError('--slug, --name and --owner are required.');
  }
  if (!isPlacement(placement)) throw new UsageError('--placement must be pool or silo.');
  // The same rule as the membership events, so access never refuses the owner the CLI accepted.
  if (!subjectSchema.safeParse(owner).success) {
    throw new UsageError('--owner must be a user id: printable characters without spaces.');
  }
  return { slug, name, owner, placement };
}
