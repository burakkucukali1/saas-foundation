// Run by web-server-report.test.ts as Next.js runs the instrumentation file: register(), then
// onRequestError for a failed render, with SENTRY_DSN set to a fake Sentry on this machine. Then an
// unhandled rejection, which must not end the web server; then a clean shutdown, which flushes.
import { shutdownWebTelemetry } from '@workspace/telemetry/web';
import { onRequestError, register } from '../../src/instrumentation.ts';

await register();
await onRequestError(
  new Error('fictional render failure token=fictional-render-token'),
  {
    path: '/t/north?token=fictional-query-token',
    method: 'GET',
    headers: { cookie: '__Host-example-session=fictional-session-id' },
  },
  {
    routerKind: 'App Router',
    routePath: '/t/[tenantSlug]',
    routeType: 'render',
    revalidateReason: undefined,
  },
);
// Waits for the rejection itself, then for the listeners that run with it (Sentry's among them).
const rejected = new Promise((resolve) =>
  process.once('unhandledRejection', () => setImmediate(resolve)),
);
void Promise.reject(new Error('fictional late-awaited prefetch'));
await rejected;
await shutdownWebTelemetry();
process.stdout.write('still serving\n');
