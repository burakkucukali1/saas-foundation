import * as Sentry from '@sentry/node';
import { reportError, startErrorReporting } from '../src/node.ts';

// `pnpm sentry:check` (docs/adr/0029): sends one test error through the same setup the services
// and the web server use (startErrorReporting, the allowlist in scrub.ts), and says whether Sentry
// accepted it. The result never holds the DSN or anything else from the environment.

type Environment = Readonly<Record<string, string | undefined>>;

/** The service tag of the test event, so it is easy to find and cannot pass for a real service. */
export const CHECK_SERVICE = 'sentry-check';
export const CHECK_MESSAGE = 'sentry:check test event';

export type CheckResult =
  'off' | 'sent' | 'failed: timeout' | 'failed: not delivered' | `failed: HTTP ${number}`;

/** Sends the test event and waits up to `timeoutMs` for Sentry's answer. */
export async function sendCheckEvent(env: Environment, timeoutMs = 10_000): Promise<CheckResult> {
  if (!startErrorReporting(CHECK_SERVICE, env)) return 'off';
  let status: number | undefined;
  Sentry.getClient()?.on('afterSendEvent', (_event, response) => {
    status = response.statusCode;
  });
  reportError(new Error(CHECK_MESSAGE));
  const flushed = await Sentry.flush(timeoutMs);
  if (!flushed) return 'failed: timeout';
  if (status === undefined) return 'failed: not delivered';
  return status >= 200 && status < 300 ? 'sent' : `failed: HTTP ${status}`;
}
