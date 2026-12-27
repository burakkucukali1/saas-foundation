import { z } from 'zod';

// Error reporting is configured only through the environment (docs/adr/0027):
//   SENTRY_DSN          the project's DSN; unset or empty turns error reporting off entirely;
//   SENTRY_ENVIRONMENT  e.g. local, ci, staging (default local);
//   SENTRY_RELEASE      e.g. a version or commit (optional).
// The DSN holds the project's public key, which is not a secret in Sentry's model (browsers send
// it), but it is still only ever set in the untracked env file or the deployment, never in the repo.

type Environment = Readonly<Record<string, string | undefined>>;

export interface ErrorReportingConfig {
  readonly dsn: string;
  readonly environment: string;
  readonly release?: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** `https://<key>@<host>/<project id>`; plain http only to this machine (tests, a local relay). */
export function isDsn(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const secure =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname));
  return (
    secure &&
    /^[A-Za-z0-9]+$/.test(url.username) &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    /^\/(?:[\w.-]+\/)*\d+$/.test(url.pathname)
  );
}

const schema = z.object({
  SENTRY_DSN: z.string().refine(isDsn).optional(),
  SENTRY_ENVIRONMENT: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/)
    .optional(),
  SENTRY_RELEASE: z
    .string()
    .regex(/^[A-Za-z0-9._@+:/-]{1,200}$/)
    .optional(),
});

/** Treats an empty value as unset: the env file lists the keys with empty values. */
function present(env: Environment): Record<string, string> {
  return Object.fromEntries(
    ['SENTRY_DSN', 'SENTRY_ENVIRONMENT', 'SENTRY_RELEASE'].flatMap((key) => {
      const value = env[key]?.trim();
      return value === undefined || value === '' ? [] : [[key, value]];
    }),
  );
}

/**
 * The configuration, or undefined when SENTRY_DSN is not set: then nothing is started and nothing
 * is sent. Throws for a malformed value, naming the variable but never its value.
 */
export function readErrorReportingConfig(env: Environment): ErrorReportingConfig | undefined {
  const result = schema.safeParse(present(env));
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid error reporting configuration: ${names.join(', ')}`);
  }
  const { SENTRY_DSN: dsn, SENTRY_ENVIRONMENT: environment, SENTRY_RELEASE: release } = result.data;
  if (dsn === undefined) return undefined;
  return {
    dsn,
    environment: environment ?? 'local',
    ...(release === undefined ? {} : { release }),
  };
}

/** Where browsers send events: the DSN's origin, for the Content-Security-Policy's connect-src. */
export function ingestOrigin(config: ErrorReportingConfig): string {
  return new URL(config.dsn).origin;
}
