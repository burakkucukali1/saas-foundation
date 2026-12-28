import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MemberHoldsRolesError,
  MembersForbiddenError,
  MembersUnavailableError,
  memberUseCases,
  type MemberChecks,
} from '../src/application/members.ts';
import { tenantUseCases } from '../src/application/tenants.ts';
import { createServiceApp, openApiDocument } from '../src/presentation/http/app.ts';
import { fakeAccessClient, inMemoryMemberStore } from './support/fake-members.ts';
import { bearer, fakeVerifier } from './support/fake-verifier.ts';
import { ALICE, ATLAS, BOB, BOREAS, MEMBERSHIPS, NOBODY } from './support/fixtures.ts';

const NOW = new Date('2026-12-27T10:00:00.000Z');
import { inMemoryTenantDirectory } from './support/in-memory-tenant-directory.ts';

// The HTTP layer with the in-memory directory and a fake token verifier; the PostgreSQL adapter is
// covered in test-integration/.

let server: Server;
let base: string;

// The access service: alice manages Atlas's members, bob may only list them, nobody may do
// anything; the subject `outage` gets no decision at all.
const access = fakeAccessClient((check) => {
  if (check.subject === 'outage') throw new Error('down');
  if (check.tenantId !== ATLAS.id) return false;
  if (check.subject === ALICE) return true;
  return check.subject === BOB && check.permission === 'tenancy.members.read';
});
const members = inMemoryMemberStore([{ tenantId: ATLAS.id, subject: ALICE, since: NOW }]);
// The entitlement and access services' answers about members, switched per test.
let checks: MemberChecks = {
  memberLimit: () => Promise.resolve(2),
  beginRemoval: () => Promise.resolve(),
};

beforeAll(async () => {
  const app = createServiceApp({
    logger: createLogger({ name: 'tenancy-test', level: 'silent' }),
    tenants: tenantUseCases({ tenants: inMemoryTenantDirectory([ATLAS, BOREAS], MEMBERSHIPS) }),
    members: memberUseCases({
      store: members,
      checks: {
        memberLimit: (token, tenantId) => checks.memberLimit(token, tenantId),
        beginRemoval: (tenantId, subject, version) =>
          checks.beginRemoval(tenantId, subject, version),
      },
      clock: () => NOW,
    }),
    access,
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

describe('members over HTTP', () => {
  const route = `/tenants/${ATLAS.id}/members`;
  const post = (subject: string, caller = ALICE) =>
    fetch(`${base}${route}`, {
      method: 'POST',
      headers: { ...bearer(caller), 'content-type': 'application/json' },
      body: JSON.stringify({ subject }),
    });
  const remove = (subject: string, caller = ALICE) =>
    fetch(`${base}${route}/${encodeURIComponent(subject)}`, {
      method: 'DELETE',
      headers: bearer(caller),
    });

  it('lists, adds and removes members, each under its own permission', async () => {
    const before = access.checks.length;
    const recorded = members.events.length;
    const listed = await fetch(`${base}${route}`, { headers: bearer(BOB) });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ items: [{ subject: ALICE, since: NOW.toISOString() }] });
    expect(access.checks[before]).toMatchObject({
      subject: BOB,
      tenantId: ATLAS.id,
      permission: 'tenancy.members.read',
      token: `token-of-${BOB}`,
    });

    const added = await post(BOB);
    expect(added.status).toBe(201);
    expect(await added.json()).toEqual({ subject: BOB, since: NOW.toISOString() });
    expect(access.checks.at(-1)?.permission).toBe('tenancy.members.manage');
    expect((await post(BOB)).status).toBe(409);

    expect((await remove(BOB)).status).toBe(204);
    expect(access.checks.at(-1)?.permission).toBe('tenancy.members.manage');
    expect((await remove(BOB)).status).toBe(404);
    expect(members.events.slice(recorded).map((event) => event.type)).toEqual(['added', 'removed']);
  });

  it('answers 403 without the permission, before anything changes', async () => {
    const events = members.events.length;
    // The reservation goes out with tenancy's own token (docs/adr/0034), so access no longer
    // checks the user: a caller without tenancy.members.manage must never reach it.
    const reserved: string[] = [];
    checks = {
      memberLimit: () => Promise.resolve(2),
      beginRemoval: (_tenantId, subject) => {
        reserved.push(subject);
        return Promise.resolve();
      },
    };
    try {
      expect((await post(NOBODY, BOB)).status).toBe(403);
      expect((await remove(ALICE, BOB)).status).toBe(403);
      expect((await remove(ALICE, NOBODY)).status).toBe(403);
      expect((await fetch(`${base}${route}`, { headers: bearer(NOBODY) })).status).toBe(403);
      // A tenant the caller has no permission in is the same as one that does not exist.
      const elsewhere = await fetch(`${base}/tenants/${BOREAS.id}/members`, {
        headers: bearer(ALICE),
      });
      expect(elsewhere.status).toBe(403);
    } finally {
      checks = { memberLimit: () => Promise.resolve(2), beginRemoval: () => Promise.resolve() };
    }
    expect(reserved).toEqual([]);
    expect(members.events.length).toBe(events);
  });

  it('answers 409 at the plan’s limit and for a member who still holds roles', async () => {
    checks = {
      memberLimit: () => Promise.resolve(1),
      beginRemoval: () => Promise.reject(new MemberHoldsRolesError()),
    };
    try {
      const full = await post(NOBODY);
      expect(full.status).toBe(409);
      expect(((await full.json()) as { detail: string }).detail).toMatch(/no more members/);
      const holding = await remove(ALICE);
      expect(holding.status).toBe(409);
      expect(((await holding.json()) as { detail: string }).detail).toMatch(/roles/);
    } finally {
      checks = { memberLimit: () => Promise.resolve(2), beginRemoval: () => Promise.resolve() };
    }
  });

  it('answers 403 when entitlement refuses the caller, or the tenant is not active', async () => {
    // Only the member limit goes out with the caller's token; a refused reservation is
    // tenancy's own failure, reported as 503 (member-checks.test.ts).
    checks = {
      memberLimit: () => Promise.reject(new MembersForbiddenError('the plan')),
      beginRemoval: () => Promise.resolve(),
    };
    try {
      expect((await post(NOBODY)).status).toBe(403);
    } finally {
      checks = { memberLimit: () => Promise.resolve(2), beginRemoval: () => Promise.resolve() };
    }
    members.inactive.add(ATLAS.id);
    try {
      expect((await post(NOBODY)).status).toBe(403);
    } finally {
      members.inactive.delete(ATLAS.id);
    }
  });

  it('fails closed with 503 when a service gives no answer', async () => {
    expect((await fetch(`${base}${route}`, { headers: bearer('outage') })).status).toBe(503);
    checks = {
      memberLimit: () => Promise.reject(new MembersUnavailableError('down')),
      beginRemoval: () => Promise.reject(new MembersUnavailableError('down')),
    };
    try {
      expect((await post(NOBODY)).status).toBe(503);
      expect((await remove(ALICE)).status).toBe(503);
    } finally {
      checks = { memberLimit: () => Promise.resolve(2), beginRemoval: () => Promise.resolve() };
    }
  });

  it('answers 400 for a malformed tenant, subject or body, and 401 without a token', async () => {
    expect(
      (await fetch(`${base}/tenants/not-a-uuid/members`, { headers: bearer(ALICE) })).status,
    ).toBe(400);
    expect((await post('')).status).toBe(400);
    // Dot segments: a URL drops them, so such a member could never be removed again.
    expect((await post('.')).status).toBe(400);
    expect((await post('..')).status).toBe(400);
    expect((await remove('with space')).status).toBe(400);
    const extra = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { ...bearer(ALICE), 'content-type': 'application/json' },
      body: JSON.stringify({ subject: BOB, systemRole: 'owner' }),
    });
    expect(extra.status).toBe(400);
    expect((await fetch(`${base}${route}`)).status).toBe(401);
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
