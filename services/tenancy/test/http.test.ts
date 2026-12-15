import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantUseCases } from '../src/application/tenants.ts';
import { createServiceApp, openApiDocument } from '../src/presentation/http/app.ts';
import { bearer, fakeVerifier } from './support/fake-verifier.ts';
import { ALICE, ATLAS, BOB, BOREAS, MEMBERSHIPS, NOBODY } from './support/fixtures.ts';
import { inMemoryTenantDirectory } from './support/in-memory-tenant-directory.ts';

// The HTTP layer with the in-memory directory and a fake token verifier; the PostgreSQL adapter is
// covered in test-integration/.

let server: Server;
let base: string;

beforeAll(async () => {
  const app = createServiceApp({
    logger: createLogger({ name: 'tenancy-test', level: 'silent' }),
    tenants: tenantUseCases({ tenants: inMemoryTenantDirectory([ATLAS, BOREAS], MEMBERSHIPS) }),
    verifier: fakeVerifier,
    readiness: { database: () => Promise.resolve() },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('tenants over HTTP', () => {
  it('serves a tenant to a member', async () => {
    const response = await fetch(`${base}/tenants/${BOREAS.slug}`, { headers: bearer(BOB) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: BOREAS.id, slug: BOREAS.slug, name: BOREAS.name });
  });

  it('answers 403 for a tenant the caller is not a member of, and the same for an unknown one', async () => {
    const notMember = await fetch(`${base}/tenants/${ATLAS.slug}`, { headers: bearer(BOB) });
    const unknown = await fetch(`${base}/tenants/no-such-tenant`, { headers: bearer(BOB) });
    expect([notMember.status, unknown.status]).toEqual([403, 403]);
    expect(notMember.headers.get('content-type')).toContain('application/problem+json');
    const strip = (body: unknown) => ({ ...(body as object), requestId: undefined });
    expect(strip(await notMember.json())).toEqual(strip(await unknown.json()));
  });

  it("lists the caller's tenants", async () => {
    const alice = await fetch(`${base}/me/tenants`, { headers: bearer(ALICE) });
    expect(await alice.json()).toEqual({
      items: [ATLAS, BOREAS].map(({ id, slug, name }) => ({ id, slug, name })),
    });
    const nobody = await fetch(`${base}/me/tenants?limit=5`, { headers: bearer(NOBODY) });
    expect(await nobody.json()).toEqual({ items: [] });
  });

  it.each([
    ['/me/tenants', undefined],
    [`/tenants/${BOREAS.slug}`, undefined],
    [`/tenants/${BOREAS.slug}`, { authorization: 'Bearer expired-token' }],
    ['/no-such-route', undefined],
  ])('answers 401 for %s without a valid token', async (route, headers) => {
    const response = await fetch(`${base}${route}`, headers === undefined ? {} : { headers });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer/);
  });

  it('answers 400 for a malformed slug and an out-of-range limit', async () => {
    expect((await fetch(`${base}/tenants/Not_A_Slug`, { headers: bearer(BOB) })).status).toBe(400);
    expect((await fetch(`${base}/me/tenants?limit=0`, { headers: bearer(BOB) })).status).toBe(400);
  });

  it('reports health without a token', async () => {
    expect((await fetch(`${base}/health/live`)).status).toBe(200);
    expect((await fetch(`${base}/health/ready`)).status).toBe(200);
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
