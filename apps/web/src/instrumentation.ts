import type { Instrumentation } from 'next';

// Next.js calls register() once per server instance, before it handles requests. Telemetry and
// error reporting run in the Node.js runtime only: their Node SDKs do not run on the edge runtime.
export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] === 'nodejs') await import('./instrumentation.node.ts');
}

/**
 * A request the server could not handle (rendering, a route, an action): reported to Sentry when
 * SENTRY_DSN is set (docs/adr/0027). Nothing of the request goes with it: no path, headers or
 * cookies; the error's message and stack are redacted like the logs.
 */
export const onRequestError: Instrumentation.onRequestError = async (error) => {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;
  const { reportError } = await import('@workspace/telemetry/web');
  reportError(error);
};
