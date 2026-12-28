import { ingestOrigin, readErrorReportingConfig } from '@workspace/error-reporting';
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

// Services: http inside one private network (or on this machine), https elsewhere (docs/adr/0013).
const serviceUrl = z
  .url({ protocol: /^https?$/ })
  .transform((value) => new URL(value))
  .refine((url) => url.href === url.origin + '/', { error: 'must be an origin without path' });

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
  /** The services the backend-for-frontend calls with the user's token (docs/adr/0016). */
  TENANCY_URL: serviceUrl,
  ACCESS_URL: serviceUrl,
  ENTITLEMENT_URL: serviceUrl,
  AUDIT_URL: serviceUrl,
  NOTIFICATION_URL: serviceUrl,
  BILLING_URL: serviceUrl,
});

/** What the proxy needs: no secrets, so it does not parse (or require) the rest. */
export interface ProxyConfig {
  readonly projectName: string;
  readonly baseUrl: URL;
  /** Keycloak: the logout form ends there, so the Content-Security-Policy allows it as a form target. */
  readonly issuer: URL;
  /** Sentry's origin, when SENTRY_DSN is set: the browser may send error reports there. */
  readonly errorReportingOrigin?: string;
}

/** Parses PROJECT_NAME, WEB_BASE_URL and OIDC_ISSUER like readWebConfig; throws naming the variables. */
export function readProxyConfig(env: Readonly<Record<string, string | undefined>>): ProxyConfig {
  const result = schema
    .pick({ PROJECT_NAME: true, WEB_BASE_URL: true, OIDC_ISSUER: true })
    .safeParse(env);
  if (!result.success) {
    throw new Error(
      `Invalid web app configuration: ${result.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    );
  }
  const errorReporting = readErrorReportingConfig(env);
  return {
    projectName: result.data.PROJECT_NAME,
    baseUrl: result.data.WEB_BASE_URL,
    issuer: result.data.OIDC_ISSUER,
    ...(errorReporting === undefined ? {} : { errorReportingOrigin: ingestOrigin(errorReporting) }),
  };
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
  readonly tenancyUrl: URL;
  readonly accessUrl: URL;
  readonly entitlementUrl: URL;
  readonly auditUrl: URL;
  readonly notificationUrl: URL;
  readonly billingUrl: URL;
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
    tenancyUrl: value.TENANCY_URL,
    accessUrl: value.ACCESS_URL,
    entitlementUrl: value.ENTITLEMENT_URL,
    auditUrl: value.AUDIT_URL,
    notificationUrl: value.NOTIFICATION_URL,
    billingUrl: value.BILLING_URL,
  };
}
