// Started by telemetry.test.ts with `node --import <src/register.ts>`, like a service.
// Serves a few requests carrying fictional secrets, then flushes telemetry and exits.
import type { AddressInfo } from 'node:net';
import { createLogger } from '@workspace/logger';
import express from 'express';
import { shutdownTelemetry } from '../../src/index.ts';
import { FIXTURE_SECRETS, INCOMING_TRACEPARENT } from './secrets.ts';

const logger = createLogger({ name: 'telemetry-fixture' });
const app = express();
app.get('/hello', (_request, response) => {
  logger.info(
    { password: FIXTURE_SECRETS.password, email: FIXTURE_SECRETS.email },
    'hello handled with Bearer %s',
    FIXTURE_SECRETS.token,
  );
  response.json({ ok: true });
});
app.get('/health/live', (_request, response) => {
  response.json({ status: 'ok' });
});
app.get('/fail', () => {
  throw new Error(`lookup failed for ${FIXTURE_SECRETS.email}`);
});
// Express's default handler would print the stack (with the email) to stderr; keep output clean.
app.use(
  (
    error: unknown,
    _request: express.Request,
    response: express.Response,
    next: express.NextFunction,
  ) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    response.status(500).end();
  },
);

const server = app.listen(0, '127.0.0.1', () => {
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  void (async () => {
    await fetch(`${base}/hello?token=${FIXTURE_SECRETS.token}&email=${FIXTURE_SECRETS.email}`, {
      headers: { traceparent: INCOMING_TRACEPARENT },
    });
    const health = await fetch(`${base}/health/live`);
    logger.info({ healthStatus: health.status }, 'health checked');
    await fetch(`${base}/fail`);
    server.close();
    await shutdownTelemetry();
  })();
});
