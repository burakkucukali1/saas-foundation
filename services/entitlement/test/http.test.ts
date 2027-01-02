import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { entitlementUseCases } from '../src/application/entitlements.ts';
import { createServiceApp, openApiDocument } from '../src/presentation/http/app.ts';
import { bearer, fakeAccessClient, fakeVerifier, serviceBearer } from './support/fake-access.ts';
import { inMemoryEntitlements } from './support/in-memory-entitlement-store.ts';

// The HTTP layer with the in-memory store, a fake token verifier and a fake access service; the
// PostgreSQL adapter is covered in test-integration/.

let server: Server;
let base: string;
const memory = inMemoryEntitlements();
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const OTHER_TENANT = '0b0b0b0b-0000-4000-8000-00000000000b';
// Fictional users: an owner of both tenants, a reader of TENANT, and a user the access service cannot
// answer for.
const OWNER = 'user-owner';
const READER = 'user-reader';
const STRANGER = 'user-stranger';
const UNANSWERED = 'user-unanswered';
const access = fakeAccessClient((check) => {
  if (check.subject === UNANSWERED) throw new Error('outage');
  if (check.subject === OWNER) return true;
  return (
    check.subject === READER &&
    check.permission === 'entitlement.entitlements.read' &&
    check.tenantId === TENANT
  );
});
const auth = bearer(OWNER);
/** The own token of the service that measures `api-calls`. */
const gateway = serviceBearer('gateway');

beforeAll(async () => {
  const app = createServiceApp({
    logger: createLogger({ name: 'entitlement-test', level: 'silent' }),
    entitlements: entitlementUseCases({
      store: memory.store,
      clock: () => new Date('2026-12-15T10:00:00.000Z'),
    }),
    verifier: fakeVerifier,
    access,
    readiness: { database: () => Promise.resolve() },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

// Every test starts from tenants the service has not heard of; each sets up what it needs.
beforeEach(() => {
  memory.reset();
});

/** Fills the tenant's api-calls of the test's month up to the free plan's limit. */
function useAllApiCalls(tenantId: string): void {
  memory.tenant(tenantId).counters.set('api-calls@2026-12-01', 1000);
}

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function record(
  meter: string,
  body: unknown,
  options: { tenantId?: string; headers?: Record<string, string> } = {},
) {
  return fetch(`${base}/tenants/${options.tenantId ?? TENANT}/usage/${meter}`, {
    method: 'POST',
    headers: { ...gateway, 'content-type': 'application/json', ...options.headers },
    body: JSON.stringify(body),
  });
}

describe('entitlements over HTTP', () => {
  it("serves the tenant's plan, features and meters", async () => {
    const response = await fetch(`${base}/tenants/${OTHER_TENANT}/entitlements`, {
      headers: auth,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      plan: { key: 'free', name: 'Free' },
      features: [],
      meters: [
        { meter: 'members', kind: 'gauge', limit: 3, used: 0 },
        { meter: 'api-calls', kind: 'monthly', limit: 1000, used: 0, periodStart: '2026-12-01' },
      ],
    });
  });

  it('records usage and gives the event of reaching the limit the request id', async () => {
    const first = await record('api-calls', { quantity: 999 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      meter: 'api-calls',
      kind: 'monthly',
      limit: 1000,
      used: 999,
      periodStart: '2026-12-01',
    });
    const last = await record(
      'api-calls',
      { quantity: 1 },
      { headers: { 'x-request-id': 'req-9' } },
    );
    expect(last.status).toBe(200);
    expect(memory.events.at(-1)).toMatchObject({
      tenantId: TENANT,
      event: { type: 'entitlement.limit.reached.v1', correlationId: 'req-9' },
    });
  });

  it('answers 409 with a problem when the limit does not allow the quantity', async () => {
    useAllApiCalls(TENANT);
    const response = await record('api-calls', { quantity: 1 });
    expect(response.status).toBe(409);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(await response.json()).toMatchObject({
      status: 409,
      detail: 'The plan allows 1000 of api-calls; 1000 are used.',
    });
  });

  it('keeps usage per tenant', async () => {
    useAllApiCalls(TENANT);
    const response = await record('api-calls', { quantity: 5 }, { tenantId: OTHER_TENANT });
    expect(await response.json()).toMatchObject({ used: 5 });
  });

  it.each([
    ['api-calls', { quantity: 0 }, 400],
    ['api-calls', { quantity: 1.5 }, 400],
    ['api-calls', { quantity: 1_000_001 }, 400],
    ['api-calls', { quantity: 1, extra: true }, 400],
    ['api-calls', {}, 400],
    ['Api-Calls', { quantity: 1 }, 400],
    ['storage', { quantity: 1 }, 404],
    ['members', { quantity: 1 }, 422],
  ])('answers usage of %s with %j with %i', async (meter, body, status) => {
    const response = await record(meter, body, { tenantId: OTHER_TENANT });
    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
  });

  it('answers whether a feature is enabled, and 404 for a feature the catalog lacks', async () => {
    const enabled = await fetch(`${base}/tenants/${TENANT}/features/custom-roles`, {
      headers: auth,
    });
    expect(await enabled.json()).toEqual({ feature: 'custom-roles', enabled: false });
    memory.tenant(TENANT).planKey = 'standard';
    const after = await fetch(`${base}/tenants/${TENANT}/features/custom-roles`, { headers: auth });
    expect(await after.json()).toEqual({ feature: 'custom-roles', enabled: true });
    const missing = await fetch(`${base}/tenants/${TENANT}/features/teleport`, { headers: auth });
    expect(missing.status).toBe(404);
  });

  it('offers no way to change the plan over HTTP', async () => {
    for (const method of ['PUT', 'POST', 'PATCH']) {
      const response = await fetch(`${base}/tenants/${TENANT}/plan`, {
        method,
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ plan: 'enterprise' }),
      });
      expect(response.status).toBe(404);
    }
  });

  it('answers 400 for a tenant id that is not a UUID', async () => {
    expect((await fetch(`${base}/tenants/not-a-uuid/entitlements`, { headers: auth })).status).toBe(
      400,
    );
  });

  it('reports readiness without a token', async () => {
    expect((await fetch(`${base}/health/ready`)).status).toBe(200);
  });
});

describe('access to entitlements', () => {
  const read = (subject: string, tenantId = TENANT) =>
    fetch(`${base}/tenants/${tenantId}/entitlements`, { headers: bearer(subject) });

  it.each([
    ['no token', {}],
    ['an invalid token', { authorization: 'Bearer expired-token' }],
  ])('answers 401 with %s, before asking the access service', async (_case, headers) => {
    const before = access.checks.length;
    const response = await fetch(`${base}/tenants/${TENANT}/entitlements`, { headers });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer/);
    expect(access.checks.length).toBe(before);
  });

  it('asks for the operation’s permission in the tenant of the path, forwarding the token', async () => {
    expect((await read(READER)).status).toBe(200);
    expect(access.checks.at(-1)).toEqual({
      token: 'token-of-user-reader',
      subject: READER,
      tenantId: TENANT,
      permission: 'entitlement.entitlements.read',
    });
  });

  it.each([
    ['the owner of the tenant', bearer(OWNER)],
    ['a member who may read', bearer(READER)],
    ['a service that does not measure the meter', serviceBearer('tenancy')],
    ['the operator', serviceBearer('operator')],
  ])('refuses usage recorded by %s with 403, and records nothing', async (_who, headers) => {
    const asked = access.checks.length;
    const refused = await record('api-calls', { quantity: 1 }, { headers });
    expect(refused.status).toBe(403);
    expect(memory.tenant(TENANT).counters.size).toBe(0);
    expect((await record('api-calls', { quantity: 1 })).status).toBe(200);
    // No permission decides it, so no role can give it.
    expect(access.checks.length).toBe(asked);
  });

  it('refuses a user before it looks at the meter', async () => {
    for (const meter of ['api-calls', 'members', 'storage']) {
      const refused = await record(meter, { quantity: 1 }, { headers: bearer(OWNER) });
      expect(refused.status).toBe(403);
    }
  });

  it('refuses a feature check without entitlement.entitlements.read, or in another tenant', async () => {
    const feature = (subject: string, tenantId = TENANT) =>
      fetch(`${base}/tenants/${tenantId}/features/custom-roles`, { headers: bearer(subject) });
    expect((await feature(READER)).status).toBe(200);
    expect(access.checks.at(-1)?.permission).toBe('entitlement.entitlements.read');
    expect((await feature(READER, OTHER_TENANT)).status).toBe(403);
    expect((await feature(STRANGER)).status).toBe(403);
  });

  it('denies by default: 403 for a caller without the permission, or in another tenant', async () => {
    expect((await read(STRANGER)).status).toBe(403);
    expect((await read(READER, OTHER_TENANT)).status).toBe(403);
  });

  it('fails closed with 503 when the access service gives no decision', async () => {
    expect((await read(UNANSWERED)).status).toBe(503);
  });
});

describe('openapi.json', () => {
  it('is up to date with the operations (run `pnpm openapi` after changing them)', () => {
    const committed: unknown = JSON.parse(
      readFileSync(path.join(import.meta.dirname, '..', 'openapi.json'), 'utf8'),
    );
    expect(committed).toEqual(openApiDocument());
  });
});
