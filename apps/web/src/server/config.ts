import { z } from 'zod';

// Configuration of the web app's backend-for-frontend, read once from the environment. Locally
// `pnpm web:dev` (tooling/scripts/src/web) builds it from .env and project.config.json.

const PROJECT_NAME = /^[a-z][a-z0-9-]*[a-z0-9]$/;
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** http only on this machine: browsers keep Secure cookies there, and nothing leaves the host. */
export function isLocalHttp(url: URL): boolean {
  return url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
}

const secureUrl = z
  .url()
  .transform((value) => new URL(value))
  .refine((url) => url.protocol === 'https:' || isLocalHttp(url), {
    error: 'must use https (plain http only on localhost)',
  });

const schema = z.object({
  PROJECT_NAME: z.string().regex(PROJECT_NAME),
  WEB_BASE_URL: secureUrl.refine((url) => url.href === `${url.origin}/`, {
    error: 'must be an origin without path, query or fragment',
  }),
  OIDC_ISSUER: secureUrl,
  OIDC_CLIENT_ID: z.string().min(1),
  OIDC_CLIENT_SECRET: z.string().min(16),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  SESSION_ENCRYPTION_KEY: z.string().min(32),
});

/** What the proxy needs: no secrets, so it does not parse (or require) the rest. */
export interface ProxyConfig {
  readonly projectName: string;
  readonly baseUrl: URL;
}

/** Parses PROJECT_NAME and WEB_BASE_URL like readWebConfig; throws naming the variables. */
export function readProxyConfig(env: Readonly<Record<string, string | undefined>>): ProxyConfig {
  const result = schema.pick({ PROJECT_NAME: true, WEB_BASE_URL: true }).safeParse(env);
  if (!result.success) {
    throw new Error(
      `Invalid web app configuration: ${result.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    );
  }
  return { projectName: result.data.PROJECT_NAME, baseUrl: result.data.WEB_BASE_URL };
}

export interface WebConfig {
  /** project.config.json `name`: session cookie names and Redis keys derive from it. */
  readonly projectName: string;
  /** Origin the browser uses, e.g. http://localhost:15000. */
  readonly baseUrl: URL;
  readonly issuer: URL;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redisUrl: string;
  /** Secret the session encryption key is derived from (session-crypto.ts). */
  readonly sessionEncryptionKey: string;
}

/**
 * Parses the environment. Errors name the variables, never their values: some of them are
 * secrets.
 */
export function readWebConfig(env: Readonly<Record<string, string | undefined>>): WebConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid web app configuration:\n  ${problems.join('\n  ')}`);
  }
  const value = result.data;
  return {
    projectName: value.PROJECT_NAME,
    baseUrl: value.WEB_BASE_URL,
    issuer: value.OIDC_ISSUER,
    clientId: value.OIDC_CLIENT_ID,
    clientSecret: value.OIDC_CLIENT_SECRET,
    redisUrl: value.REDIS_URL,
    sessionEncryptionKey: value.SESSION_ENCRYPTION_KEY,
  };
}
