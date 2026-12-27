// A process that uses error reporting as a service does; run by node.test.ts with SENTRY_* set to a
// fake Sentry server on this machine. Mode `capture` reports an error with everything around it that
// must not be sent; `rejection` leaves a promise rejection unhandled; `uncaught` throws.
import * as Sentry from '@sentry/node';
import { flushErrorReporting, reportError, startErrorReporting } from '../../src/node.ts';

const mode = process.argv[2];
const running = startErrorReporting('fixture-service');
process.stdout.write(`started=${String(running)}\n`);

// What a careless caller could put on the scope: none of it may reach Sentry.
Sentry.setUser({ id: 'fictional-user', email: 'alice@example.test', ip_address: '192.0.2.1' });
Sentry.setExtra('body', { password: 'fictional-password' });
Sentry.setContext('request', { cookie: '__Host-session=fictional-session-id' });
Sentry.setTag('user_email', 'alice@example.test');
Sentry.addBreadcrumb({ message: 'GET /account', data: { cookie: 'fictional-session-id' } });

const error = new Error(
  'failed: Authorization: Bearer fictional.bearer.token password=fictional-password',
  {
    cause: new Error('postgres://app:fictional-db-password@db/tenancy refused'),
  },
);

if (mode === 'capture') {
  reportError(error, { tenantId: '0b9c1c5e-7d1a-4c3e-9f3a-2f4b5c6d7e8f', requestId: 'req-123' });
  await flushErrorReporting();
} else if (mode === 'rejection') {
  void Promise.reject(error);
} else if (mode === 'uncaught') {
  setTimeout(() => {
    throw error;
  }, 0);
}
