import * as Sentry from '@sentry/node';
import { readErrorReportingConfig } from './config.ts';
import { errorTags, sharedOptions, type ErrorContext } from './options.ts';

// Error reporting for Node processes: the services (started with their telemetry preload) and the
// web app's server (from its instrumentation file). Without SENTRY_DSN nothing is started, and
// reportError does nothing (docs/adr/0027).

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * What an unhandled rejection does once reported:
 * - `crash` (services): it ends the process, as Node does without a listener;
 * - `keep`: the process keeps running. This is for the web server, where Next.js has its own
 *   listener that logs rejections and keeps serving (late-awaited prefetches reject harmlessly).
 */
export type UnhandledRejections = 'crash' | 'keep';

export interface StartOptions {
  readonly unhandledRejections?: UnhandledRejections;
}

/**
 * Rejections @sentry/node 11.29.0 skips in every mode, without reporting them or ending the process
 * (its DEFAULT_IGNORES, which `ignore` can extend but not remove). For `crash` they are raised
 * again, so they still end the process as before.
 */
const SDK_IGNORED_REJECTIONS: ReadonlySet<string> = new Set([
  'AbortError',
  'AI_NoOutputGeneratedError',
]);

function ignoredBySdk(reason: unknown): boolean {
  if (typeof reason !== 'object' || reason === null) return false;
  const name: unknown = (reason as { name?: unknown }).name;
  return typeof name === 'string' && SDK_IGNORED_REJECTIONS.has(name);
}

let started = false;

/**
 * Starts error reporting if SENTRY_DSN is set; returns whether it runs. Uncaught exceptions are
 * reported, then end the process as before (Sentry leaves the exit to any other listener, such as
 * Next.js's). Unhandled rejections are reported, then handled as `unhandledRejections` says.
 */
export function startErrorReporting(
  service: string,
  env: Environment = process.env,
  options: StartOptions = {},
): boolean {
  if (started) return true;
  const config = readErrorReportingConfig(env);
  if (config === undefined) return false;
  const crash = (options.unhandledRejections ?? 'crash') === 'crash';
  Sentry.init({
    ...sharedOptions(config, service),
    // Sentry's default integrations instrument http, express, pg and more; we want none of them.
    defaultIntegrations: false,
    integrations: [
      Sentry.onUncaughtExceptionIntegration(),
      Sentry.onUnhandledRejectionIntegration({ mode: crash ? 'strict' : 'none' }),
      Sentry.linkedErrorsIntegration(),
    ],
    // The host name is not needed to find an error: the service tag says where it happened.
    includeServerName: false,
  });
  if (crash) {
    // Thrown from the listener, the rejection becomes an uncaught exception: reported and fatal.
    process.on('unhandledRejection', (reason) => {
      if (ignoredBySdk(reason)) throw reason;
    });
  }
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
