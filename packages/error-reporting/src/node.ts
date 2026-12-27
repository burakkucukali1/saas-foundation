import * as Sentry from '@sentry/node';
import { readErrorReportingConfig } from './config.ts';
import { errorTags, sharedOptions, type ErrorContext } from './options.ts';

// Error reporting for Node processes: the services (started with their telemetry preload) and the
// web app's server (from its instrumentation file). Without SENTRY_DSN nothing is started, and
// reportError does nothing (docs/adr/0027).

type Environment = Readonly<Record<string, string | undefined>>;

let started = false;

/**
 * Starts error reporting if SENTRY_DSN is set; returns whether it runs. Uncaught exceptions are
 * reported, then end the process as before; unhandled rejections are reported and raised as
 * uncaught exceptions (`strict`), as Node does without a listener.
 */
export function startErrorReporting(service: string, env: Environment = process.env): boolean {
  if (started) return true;
  const config = readErrorReportingConfig(env);
  if (config === undefined) return false;
  Sentry.init({
    ...sharedOptions(config, service),
    // Sentry's default integrations instrument http, express, pg and more; we want none of them.
    defaultIntegrations: false,
    integrations: [
      Sentry.onUncaughtExceptionIntegration(),
      Sentry.onUnhandledRejectionIntegration({ mode: 'strict' }),
      Sentry.linkedErrorsIntegration(),
    ],
    // The host name is not needed to find an error: the service tag says where it happened.
    includeServerName: false,
  });
  started = true;
  return true;
}

/** Reports an error with only the tenant id and request id attached; does nothing when off. */
export function reportError(error: unknown, context: ErrorContext = {}): void {
  if (!started) return;
  Sentry.captureException(error, { tags: errorTags(context) });
}

/** Sends what is queued, for a clean shutdown; resolves at once when off. */
export async function flushErrorReporting(timeoutMs = 2000): Promise<void> {
  if (started) await Sentry.flush(timeoutMs);
}
