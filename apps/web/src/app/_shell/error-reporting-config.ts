import { readErrorReportingConfig, type ErrorReportingConfig } from '@workspace/error-reporting';

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The browser's error reporting configuration (docs/adr/0027), read by the layout on the server, or
 * undefined without SENTRY_DSN: then the layout renders no reporter, and the page loads no SDK. The
 * DSN carries the Sentry project's public key, which browsers send with every event by design; it
 * is no session data and no token.
 */
export function browserErrorReportingConfig(
  env: Environment = process.env,
): ErrorReportingConfig | undefined {
  return readErrorReportingConfig(env);
}
