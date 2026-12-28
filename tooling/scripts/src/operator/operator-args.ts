// The operator actions of `pnpm cli` (docs/adr/0038) and their arguments. Only what is listed here
// parses; anything else is a usage error. Node built-ins and Zod only.
import { z } from 'zod';

/** As the tenancy service's TENANT_SLUG (services/tenancy/src/domain/tenant.ts). */
const SLUG = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const PLAN_KEY = /^[a-z][a-z0-9-]{0,62}$/;

/** A tenant by its slug or its id; the services take both (an id is lowercased). */
const tenant = z.union([z.uuid().transform((id) => id.toLowerCase()), z.string().regex(SLUG)]);

const tenantsList = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  after: z.string().regex(SLUG).optional(),
});
const oneTenant = z.strictObject({ tenant });
const planChange = z.strictObject({ tenant, plan: z.string().regex(PLAN_KEY) });

export type OperatorCommand =
  | ({ readonly action: 'tenants list' } & z.infer<typeof tenantsList>)
  | ({ readonly action: 'tenant show' | 'members list' | 'plan show' } & z.infer<typeof oneTenant>)
  | ({ readonly action: 'plan change' } & z.infer<typeof planChange>);

export const OPERATOR_USAGE = [
  'Usage: pnpm cli <action>',
  '  tenants list [--limit <1-100>] [--after <slug>]',
  '  tenant show --tenant <slug|id>',
  '  members list --tenant <slug|id>',
  '  plan show --tenant <slug|id>',
  '  plan change --tenant <slug|id> --plan <plan>',
  '  tenant create --slug <slug> --name <name> --owner <user id> [--placement pool|silo]',
].join('\n');

export class OperatorUsageError extends Error {
  constructor() {
    super(OPERATOR_USAGE);
    this.name = 'OperatorUsageError';
  }
}

/** `--name value` pairs, each name at most once; undefined when they are not that. */
function options(args: readonly string[]): Record<string, string> | undefined {
  if (args.length % 2 !== 0) return undefined;
  const found: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index] ?? '';
    const name = flag.startsWith('--') ? flag.slice(2) : '';
    if (name === '' || Object.hasOwn(found, name)) return undefined;
    found[name] = args[index + 1] ?? '';
  }
  return found;
}

/** Parses an operator action (`plan change --tenant north --plan team`); throws the usage otherwise. */
export function parseOperatorArgs(args: readonly string[]): OperatorCommand {
  const [noun = '', verb = '', ...rest] = args;
  const given = options(rest);
  if (given === undefined) throw new OperatorUsageError();
  const parse = <T>(schema: z.ZodType<T>): T => {
    const parsed = schema.safeParse(given);
    if (!parsed.success) throw new OperatorUsageError();
    return parsed.data;
  };
  const action = `${noun} ${verb}`;
  switch (action) {
    case 'tenants list':
      return { action, ...parse(tenantsList) };
    case 'tenant show':
    case 'members list':
    case 'plan show':
      return { action, ...parse(oneTenant) };
    case 'plan change':
      return { action, ...parse(planChange) };
    default:
      throw new OperatorUsageError();
  }
}
