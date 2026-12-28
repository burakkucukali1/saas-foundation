import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHttpApp, registerOperations } from '@workspace/http';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  callingService,
  callingServiceGuard,
  requireAuthentication,
  requireCallingService,
  serviceClientId,
  type AccessTokenVerifier,
  type Principal,
} from '../src/index.ts';

function principal(clientId: string, username: string | undefined): Principal {
  return {
    subject: 'fictional-subject',
    username,
    clientId,
    sessionId: undefined,
    expiresAt: new Date('2026-12-28T12:05:00.000Z'),
  };
}

describe('callingService', () => {
  it("names the service of a token issued to its own client's service account", () => {
    expect(callingService(principal('tenancy-service', 'service-account-tenancy-service'))).toBe(
      'tenancy',
    );
  });

  it("refuses a user's token, whichever client it came from", () => {
    expect(callingService(principal('web', 'alice'))).toBeUndefined();
    // A user named like a service account, signed in through the web client.
    expect(callingService(principal('web', 'service-account-tenancy-service'))).toBeUndefined();
    // A user signed in through a service's client (which the realm does not allow).
    expect(callingService(principal('tenancy-service', 'alice'))).toBeUndefined();
    expect(callingService(principal('tenancy-service', undefined))).toBeUndefined();
  });

  it("refuses another client's service account, and clients that only look like a service's", () => {
    expect(callingService(principal('reporting', 'service-account-reporting'))).toBeUndefined();
    expect(callingService(principal('-service', 'service-account--service'))).toBeUndefined();
    expect(
      callingService(principal('Tenancy-service', 'service-account-Tenancy-service')),
    ).toBeUndefined();
    expect(
      callingService(principal('tenancy-service', 'service-account-access-service')),
    ).toBeUndefined();
  });

  it('gives the client id of a service, and refuses an invalid name', () => {
    expect(serviceClientId('tenancy')).toBe('tenancy-service');
    expect(() => serviceClientId('Tenancy')).toThrow('Invalid service name');
  });
});

const tokens: Readonly<Record<string, Principal>> = {
  operator: principal('operator-service', 'service-account-operator-service'),
  tenancy: principal('tenancy-service', 'service-account-tenancy-service'),
  access: principal('access-service', 'service-account-access-service'),
  alice: principal('web', 'alice'),
};

const verifier: AccessTokenVerifier = {
  verify: (token) => {
    const found = tokens[token];
    return found === undefined
      ? Promise.reject(new Error('unknown token'))
      : Promise.resolve(found);
  },
};

let server: Server;
let base: string;

beforeAll(async () => {
  const logger = createLogger({ name: 'auth-test', level: 'silent' });
  const app = createHttpApp({
    logger,
    routes: (router) => {
      router.use('/internal', requireAuthentication(verifier, logger));
      router.post('/internal/removals', (_request, response) => {
        requireCallingService(response, 'tenancy');
        response.status(204).end();
      });
      // A handler that checks nothing itself: the group's guard refuses for it.
      registerOperations(
        router,
        [
          {
            operationId: 'operatorPing',
            method: 'post',
            path: '/internal/operator-pings',
            summary: 'A fictional operator-only operation',
            authenticated: true,
            responses: { 204: { description: 'Done' } },
          },
        ] as const,
        {
          operatorPing: (_input, _request, response) => {
            response.status(204).end();
            return Promise.resolve();
          },
        },
        { authorize: callingServiceGuard('operator') },
      );
    },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function call(token: string, path = '/internal/removals'): Promise<number> {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
  await response.body?.cancel();
  return response.status;
}

describe('requireCallingService', () => {
  it('lets the named service through', async () => {
    expect(await call('tenancy')).toBe(204);
  });

  it("refuses a user's token and another service's with 403", async () => {
    expect(await call('alice')).toBe(403);
    expect(await call('access')).toBe(403);
    // The operator is a service of its own, not any service's stand-in (docs/adr/0038).
    expect(await call('operator')).toBe(403);
  });
});

describe('callingServiceGuard', () => {
  it('lets only the named service reach every operation of its group', async () => {
    expect(await call('operator', '/internal/operator-pings')).toBe(204);
    expect(await call('tenancy', '/internal/operator-pings')).toBe(403);
    expect(await call('alice', '/internal/operator-pings')).toBe(403);
  });
});
