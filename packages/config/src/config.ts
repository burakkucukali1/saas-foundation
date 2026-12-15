import { z } from 'zod';

export type Environment = Readonly<Record<string, string | undefined>>;

/** Raised when the environment does not match the schema. Lists variable names and rules, never values. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const name = issue.path.length > 0 ? issue.path.map(String).join('.') : '(environment)';
  // Zod's own messages state the rule and the received type, not the received value. Custom
  // messages (.refine, .check) must not include the value either.
  return `${name}: ${issue.message}`;
}

/** Parses the environment with a Zod schema. Throws ConfigError if it does not match. */
export function loadConfig<Schema extends z.ZodType>(
  schema: Schema,
  env: Environment = process.env,
): z.output<Schema> {
  const result = schema.safeParse(env);
  if (!result.success) throw new ConfigError(result.error.issues.map(describeIssue));
  return result.data;
}

/**
 * Like loadConfig, but on invalid configuration writes the problems to standard error and stops the
 * process with exit code 1. Use it once, at service start-up.
 */
export function loadConfigOrExit<Schema extends z.ZodType>(
  schema: Schema,
  env: Environment = process.env,
): z.output<Schema> {
  try {
    return loadConfig(schema, env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

/** A TCP port number given as a string, such as `HTTP_PORT=3000`. */
export function port(): z.ZodCoercedNumber {
  return z.coerce.number().int().min(1).max(65_535);
}

/**
 * A boolean flag given as `true` or `false`. Avoid `z.coerce.boolean()`, which turns the string
 * "false" into true.
 */
export function booleanFlag(): z.ZodPipe<
  z.ZodEnum<{ true: 'true'; false: 'false' }>,
  z.ZodTransform<boolean, 'true' | 'false'>
> {
  return z.enum(['true', 'false']).transform((value) => value === 'true');
}
