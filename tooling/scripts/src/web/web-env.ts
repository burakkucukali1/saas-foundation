// Environment of the web app (apps/web) for the local infrastructure: names and ports from
// project.config.json, secrets from .env. Values are passed to the child process, never printed.
import type { ComposeContext } from '../infra/compose.ts';

/** The .env keys the web app needs. */
export const WEB_SECRETS = [
  'WEB_CLIENT_SECRET',
  'REDIS_WEB_PASSWORD',
  'SESSION_ENCRYPTION_KEY',
] as const;

function required(dotenv: Readonly<Record<string, string>>, keys: readonly string[]): void {
  const missing = keys.filter((key) => (dotenv[key] ?? '') === '');
  if (missing.length > 0) {
    throw new Error(`.env lacks ${missing.join(', ')}. Run \`pnpm env:init\` first.`);
  }
}

export function webEnv(
  context: Pick<ComposeContext, 'config' | 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  required(dotenv, WEB_SECRETS);
  const { name } = context.config;
  const { WEB_PORT, KEYCLOAK_PORT, REDIS_PORT } = context.ports;
  const redisPassword = encodeURIComponent(dotenv['REDIS_WEB_PASSWORD'] ?? '');
  return {
    PORT: String(WEB_PORT),
    PROJECT_NAME: name,
    WEB_BASE_URL: `http://localhost:${WEB_PORT}`,
    // KC_HOSTNAME in infra/compose.yaml makes this the issuer of every token.
    OIDC_ISSUER: `http://localhost:${KEYCLOAK_PORT}/realms/${name}`,
    OIDC_CLIENT_ID: 'web',
    OIDC_CLIENT_SECRET: dotenv['WEB_CLIENT_SECRET'] ?? '',
    // 127.0.0.1, not localhost: Redis binds to IPv4 only, and localhost may resolve to ::1.
    REDIS_URL: `redis://web:${redisPassword}@127.0.0.1:${REDIS_PORT}`,
    SESSION_ENCRYPTION_KEY: dotenv['SESSION_ENCRYPTION_KEY'] ?? '',
    NEXT_TELEMETRY_DISABLED: '1',
  };
}

/** The error reporting variables (docs/adr/0027), all optional; empty means off. */
export const ERROR_REPORTING_KEYS = ['SENTRY_DSN', 'SENTRY_ENVIRONMENT', 'SENTRY_RELEASE'] as const;

/**
 * Error reporting for `web:dev` and `web:start`: the values of .env, where the developer puts
 * their own DSN. Every key is set, empty when .env has none, so a value exported in the shell
 * cannot turn reporting on unnoticed.
 */
export function errorReportingEnv(
  dotenv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(ERROR_REPORTING_KEYS.map((key) => [key, dotenv[key]?.trim() ?? '']));
}

/**
 * The environment of `pnpm sentry:check`: the shell's, with its SENTRY_* values replaced by the
 * env file's (errorReportingEnv), so it reports exactly as `web:dev` would.
 */
export function sentryCheckEnv(
  shell: Readonly<Record<string, string | undefined>>,
  dotenv: Readonly<Record<string, string>>,
): Record<string, string | undefined> {
  const keys: readonly string[] = ERROR_REPORTING_KEYS;
  const rest = Object.entries(shell).filter(([key]) => !keys.includes(key));
  return { ...Object.fromEntries(rest), ...errorReportingEnv(dotenv) };
}

/**
 * For the end-to-end tests only: the password of the fictional local users; Grafana's local admin
 * login, through which the observability tests read Tempo and Loki; and Mailpit's API, where the
 * notification tests read the emails (apps/web/e2e). An operator action of the tests runs through
 * the operator CLI (../operator/cli.ts), which reads its secret itself.
 */
export function e2eEnv(
  context: Pick<ComposeContext, 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  required(dotenv, ['LOCAL_TEST_USER_PASSWORD', 'GRAFANA_ADMIN_USER', 'GRAFANA_ADMIN_PASSWORD']);
  return {
    E2E_USER_PASSWORD: dotenv['LOCAL_TEST_USER_PASSWORD'] ?? '',
    E2E_GRAFANA_URL: `http://127.0.0.1:${String(context.ports.GRAFANA_PORT)}`,
    E2E_GRAFANA_USER: dotenv['GRAFANA_ADMIN_USER'] ?? '',
    E2E_GRAFANA_PASSWORD: dotenv['GRAFANA_ADMIN_PASSWORD'] ?? '',
    E2E_MAILPIT_URL: `http://127.0.0.1:${String(context.ports.MAILPIT_UI_PORT)}`,
    // The observability tests send a traceparent and look its trace up; outside the tests the web
    // app ignores trace context from the browser (@workspace/telemetry/web).
    WEB_TRUST_INCOMING_TRACE: 'true',
  };
}
