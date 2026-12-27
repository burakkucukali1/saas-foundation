// Started by reporting-service.test.ts with `node --import <src/register.ts>`, as a
// service is (docs/adr/0027). One operation fails for a request that carries a cookie, a bearer
// token and a password in its body; then telemetry is shut down, which also flushes error reports.
import type { AddressInfo } from 'node:net';
import { createLogger } from '@workspace/logger';
import { createHttpApp, registerOperations } from '@workspace/http';
import { z } from 'zod';
import { shutdownTelemetry } from '../../src/index.ts';

// reporting-service.test.ts checks for these values.
const FIXTURE_TENANT = '5e7a9c1b-3d5f-4b7d-9f1a-3c5e7a9c1b30';
const FIXTURE_REQUEST_ID = 'req-fictional-service';

const app = createHttpApp({
  logger: createLogger({ name: 'reporting-fixture', level: 'silent' }),
  routes: (router) => {
    registerOperations(
      router,
      [
        {
          operationId: 'failing',
          method: 'post',
          path: '/v1/tenants/:tenantId/failing',
          summary: 'Fails',
          permission: 'fictional.write',
          params: z.strictObject({ tenantId: z.uuid() }),
          body: z.strictObject({ password: z.string() }),
          responses: { 204: { description: 'Never' } },
        },
      ],
      {
        failing: () => {
          throw new Error('fictional failure in a handler');
        },
      },
      { authorize: () => () => Promise.resolve() },
    );
  },
});

const server = app.listen(0, '127.0.0.1', () => {
  const { port } = server.address() as AddressInfo;
  void (async () => {
    const response = await fetch(
      `http://127.0.0.1:${String(port)}/v1/tenants/${FIXTURE_TENANT}/failing`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-request-id': FIXTURE_REQUEST_ID,
          cookie: 'session=fictional-session-id',
          authorization: 'Bearer fictional.bearer.token',
        },
        body: JSON.stringify({ password: 'fictional-password' }),
      },
    );
    process.stdout.write(`status=${String(response.status)}\n`);
    server.close();
    await shutdownTelemetry();
  })();
});
