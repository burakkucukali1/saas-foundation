import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { invitationUseCases } from '../src/application/invitations.ts';
import {
  MemberHoldsRolesError,
  MembersForbiddenError,
  MembersUnavailableError,
  memberUseCases,
  RoleNotAllowedError,
  RoleNotFoundError,
  type MemberChecks,
} from '../src/application/members.ts';
import { operatorUseCases } from '../src/application/operator.ts';
import { tenantUseCases } from '../src/application/tenants.ts';
import { createServiceApp, openApiDocument } from '../src/presentation/http/app.ts';
import {
  countingSecrets,
  fakeAccessClient,
  fakeDirectory,
  inMemoryInvitationStore,
  inMemoryMemberStore,
  recordingMailer,
} from './support/fake-members.ts';
import { unusedSelfService } from './support/fake-self-service.ts';
import { bearer, fakeVerifier } from './support/fake-verifier.ts';
import { ALICE, ATLAS, BOB, BOREAS, MEMBERSHIPS, NOBODY } from './support/fixtures.ts';
import { inMemoryOperatorDirectory } from './support/in-memory-operator-directory.ts';
import { inMemoryTenantDirectory } from './support/in-memory-tenant-directory.ts';

const NOW = new Date('2026-12-27T10:00:00.000Z');

// The HTTP layer with the in-memory stores and a fake token verifier; the PostgreSQL adapters are
// covered in test-integration/.

let server: Server;
let base: string;

// The access service: alice manages Atlas's members, bob may only list them, as every member may
// (docs/adr/0057), nobody may do anything; the subject `outage` gets no decision at all.
const access = fakeAccessClient((check) => {
  if (check.subject === 'outage') throw new Error('down');
  if (check.tenantId !== ATLAS.id) return false;
  if (check.subject === ALICE) return true;
  return check.subject === BOB && check.permission === 'tenancy.members.read';
});
const members = inMemoryMemberStore([{ tenantId: ATLAS.id, subject: ALICE, since: NOW }]);
const invitationStore = inMemoryInvitationStore(members, [ATLAS, BOREAS]);
const mailer = recordingMailer();
// The entitlement and access services' answers about members, switched per test.
const DEFAULT_CHECKS: MemberChecks = {
  memberLimit: () => Promise.resolve(10),
  mayGiveRole: () => Promise.resolve(),
  beginRemoval: () => Promise.resolve(),
};
let checks: MemberChecks = DEFAULT_CHECKS;
const proxiedChecks: MemberChecks = {
  memberLimit: (token, tenantId) => checks.memberLimit(token, tenantId),
  mayGiveRole: (token, tenantId, role) => checks.mayGiveRole(token, tenantId, role),
  beginRemoval: (tenantId, subject, version) => checks.beginRemoval(tenantId, subject, version),
};

async function withChecks(replacement: MemberChecks, work: () => Promise<void>): Promise<void> {
  checks = replacement;
  try {
    await work();
  } finally {
    checks = DEFAULT_CHECKS;
  }
}

const directory = fakeDirectory({
  [ALICE]: { name: 'Alice Example', email: 'alice@example.test' },
});

beforeAll(async () => {
  const app = createServiceApp({
    logger: createLogger({ name: 'tenancy-test', level: 'silent' }),
    tenants: tenantUseCases({ tenants: inMemoryTenantDirectory([ATLAS, BOREAS], MEMBERSHIPS) }),
    members: memberUseCases({
      store: members,
      checks: proxiedChecks,
      directory,
      clock: () => NOW,
    }),
    invitations: invitationUseCases({
      store: invitationStore,
      checks: proxiedChecks,
      secrets: countingSecrets(),
      mailer,
      acceptUrl: (token) => `http://localhost:3000/invitations/accept?token=${token}`,
      clock: () => NOW,
    }),
    // The operator's reads are covered by test/operator.test.ts.
    operator: operatorUseCases({
      directory: inMemoryOperatorDirectory([], []),
      clock: () => NOW,
    }),
    // Covered by test/self-service.test.ts.
    selfService: unusedSelfService,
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

const membersRoute = `/tenants/${ATLAS.id}/members`;
const invitationsRoute = `/tenants/${ATLAS.id}/invitations`;

const remove = (subject: string, caller = ALICE) =>
  fetch(`${base}${membersRoute}/${encodeURIComponent(subject)}`, {
    method: 'DELETE',
    headers: bearer(caller),
  });

const invite = (email: string, caller = ALICE, body: unknown = { email, locale: 'en' }) =>
  fetch(`${base}${invitationsRoute}`, {
    method: 'POST',
    headers: { ...bearer(caller), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const resend = (id: string, caller = ALICE, body: unknown = { locale: 'en' }) =>
  fetch(`${base}${invitationsRoute}/${id}/resend`, {
    method: 'POST',
    headers: { ...bearer(caller), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const accept = (token: string, caller: string, body: unknown = { token }) =>
  fetch(`${base}/invitations/accept`, {
    method: 'POST',
    headers: { ...bearer(caller), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

/** The token of the link in the last email sent. */
function lastToken(): string {
  const url = mailer.sent.at(-1)?.email.acceptUrl ?? 'http://none';
  return new URL(url).searchParams.get('token') ?? '';
}

/** Withdraws every open invitation of Atlas, as alice, so each test starts with free seats. */
async function withdrawAll(): Promise<void> {
  for (const invitation of await invitationStore.list(ATLAS.id, NOW)) {
    await fetch(`${base}${invitationsRoute}/${invitation.id}`, {
      method: 'DELETE',
      headers: bearer(ALICE),
    });
  }
}

describe('members over HTTP', () => {
  it('lists and removes members, each under its own permission', async () => {
    members.join(ATLAS.id, { subject: BOB, since: NOW }, 'r');
    const before = access.checks.length;
    const recorded = members.events.length;
    const listed = await fetch(`${base}${membersRoute}`, { headers: bearer(BOB) });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      items: [
        {
          subject: ALICE,
          since: NOW.toISOString(),
          name: 'Alice Example',
          email: 'alice@example.test',
        },
        { subject: BOB, since: NOW.toISOString() },
      ],
    });
    expect(access.checks[before]).toMatchObject({
      subject: BOB,
      tenantId: ATLAS.id,
      permission: 'tenancy.members.read',
      token: `token-of-${BOB}`,
    });
    expect((await remove(BOB)).status).toBe(204);
    expect(access.checks.at(-1)?.permission).toBe('tenancy.members.manage');
    expect((await remove(BOB)).status).toBe(404);
    // Access may hear of the removal later and still say yes: the list is for members only.
    const names = directory.asked.length;
    const removed = await fetch(`${base}${membersRoute}`, { headers: bearer(BOB) });
    expect(removed.status).toBe(403);
    expect(directory.asked.length).toBe(names);
    // Who removed the member is the caller of the verified token (docs/adr/0061).
    expect(members.events.slice(recorded)).toEqual([
      expect.objectContaining({ type: 'removed', subject: BOB, removedBy: ALICE }),
    ]);
  });

  it('has no operation that adds a user by id: members join by invitation', async () => {
    const response = await fetch(`${base}${membersRoute}`, {
      method: 'POST',
      headers: { ...bearer(ALICE), 'content-type': 'application/json' },
      body: JSON.stringify({ subject: BOB }),
    });
    expect(response.status).toBe(404);
  });

  it('answers 403 without the permission, before anything changes', async () => {
    const events = members.events.length;
    directory.asked.length = 0;
    // The reservation goes out with tenancy's own token (docs/adr/0034), so access no longer
    // checks the user: a caller without tenancy.members.manage must never reach it.
    const reserved: string[] = [];
    await withChecks(
      {
        ...DEFAULT_CHECKS,
        beginRemoval: (_tenantId, subject) => {
          reserved.push(subject);
          return Promise.resolve();
        },
      },
      async () => {
        expect((await remove(ALICE, BOB)).status).toBe(403);
        expect((await remove(ALICE, NOBODY)).status).toBe(403);
        expect((await fetch(`${base}${membersRoute}`, { headers: bearer(NOBODY) })).status).toBe(
          403,
        );
        // A tenant the caller has no permission in is the same as one that does not exist.
        const elsewhere = await fetch(`${base}/tenants/${BOREAS.id}/members`, {
          headers: bearer(ALICE),
        });
        expect(elsewhere.status).toBe(403);
      },
    );
    expect(reserved).toEqual([]);
    expect(members.events.length).toBe(events);
    // Nobody's name was looked up for a caller who may not see it.
    expect(directory.asked).toEqual([]);
  });

  it('answers 409 for a member who still holds roles, and 503 without an answer', async () => {
    await withChecks(
      { ...DEFAULT_CHECKS, beginRemoval: () => Promise.reject(new MemberHoldsRolesError()) },
      async () => {
        const holding = await remove(ALICE);
        expect(holding.status).toBe(409);
        const refused = (await holding.json()) as { detail: string };
        expect(refused.detail).toMatch(/roles/);
        // A race, not a rule: no code, so a client says "changed meanwhile".
        expect(refused).not.toHaveProperty('code');
      },
    );
    await withChecks(
      {
        ...DEFAULT_CHECKS,
        beginRemoval: () => Promise.reject(new MembersUnavailableError('down')),
      },
      async () => {
        expect((await remove(ALICE)).status).toBe(503);
      },
    );
    expect((await fetch(`${base}${membersRoute}`, { headers: bearer('outage') })).status).toBe(503);
  });

  it('answers 400 for a malformed tenant or subject, and 401 without a token', async () => {
    expect(
      (await fetch(`${base}/tenants/not-a-uuid/members`, { headers: bearer(ALICE) })).status,
    ).toBe(400);
    expect((await remove('with space')).status).toBe(400);
    expect((await fetch(`${base}${membersRoute}`)).status).toBe(401);
  });
});

describe('invitations over HTTP (docs/adr/0035)', () => {
  it('invites an address, lists it, and lets the invited user accept with the emailed link', async () => {
    await withdrawAll();
    const before = access.checks.length;
    const created = await invite(`${BOB}@example.test`);
    expect(created.status).toBe(201);
    const invitation = (await created.json()) as { id: string };
    expect(invitation).toEqual({
      id: expect.any(String) as unknown,
      email: `${BOB}@example.test`,
      invitedBy: ALICE,
      createdAt: NOW.toISOString(),
      expiresAt: '2027-01-03T10:00:00.000Z',
    });
    expect(access.checks.slice(before).map((check) => check.permission)).toEqual([
      'tenancy.members.manage',
    ]);
    expect(mailer.sent.at(-1)).toMatchObject({
      tenantId: ATLAS.id,
      email: { to: `${BOB}@example.test`, locale: 'en', tenantName: ATLAS.name },
    });
    const listed = await fetch(`${base}${invitationsRoute}`, { headers: bearer(ALICE) });
    expect(listed.status).toBe(200);
    expect(access.checks.at(-1)?.permission).toBe('tenancy.members.manage');
    // Who may only see the members sees no invitation: it names an address of someone outside.
    const byReader = await fetch(`${base}${invitationsRoute}`, { headers: bearer(BOB) });
    expect(byReader.status).toBe(403);
    expect(((await listed.json()) as { items: unknown[] }).items).toEqual([invitation]);

    // Accepting asks the access service nothing: bob is no member of Atlas yet.
    const checked = access.checks.length;
    const accepted = await accept(lastToken(), BOB);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ id: ATLAS.id, slug: ATLAS.slug, name: ATLAS.name });
    expect(access.checks.length).toBe(checked);
    expect(await members.has(ATLAS.id, BOB)).toBe(true);
    // Single use.
    expect((await accept(lastToken(), BOB)).status).toBe(404);
    await members.remove(ATLAS.id, BOB, ALICE, 1000, 'r', NOW);
  });

  it('sends an invitation again with a new link, and the old one stops working', async () => {
    await withdrawAll();
    const { id } = (await (await invite('again@example.test')).json()) as { id: string };
    const oldLink = lastToken();
    const again = await resend(id);
    expect(again.status).toBe(201);
    const renewed = (await again.json()) as { id: string; email: string };
    expect(renewed.email).toBe('again@example.test');
    expect(renewed.id).not.toBe(id);
    expect(lastToken()).not.toBe(oldLink);
    expect((await accept(oldLink, BOB)).status).toBe(404);
    expect((await resend(id)).status).toBe(404);
    expect((await resend(renewed.id, ALICE, { locale: 'fr' })).status).toBe(400);
  });

  it('refuses a second open invitation of an address, and frees it when withdrawn', async () => {
    await withdrawAll();
    expect((await invite('twice@example.test')).status).toBe(201);
    const again = await invite('TWICE@example.test');
    expect(again.status).toBe(409);
    const refused = (await again.json()) as { detail: string; code: string };
    expect(refused.detail).toMatch(/open invitation/);
    expect(refused.code).toBe('already-invited');
    const [open] = await invitationStore.list(ATLAS.id, NOW);
    const withdrawn = await fetch(`${base}${invitationsRoute}/${open?.id ?? ''}`, {
      method: 'DELETE',
      headers: bearer(ALICE),
    });
    expect(withdrawn.status).toBe(204);
    expect((await invite('twice@example.test')).status).toBe(201);
    const unknown = await fetch(`${base}${invitationsRoute}/${ATLAS.id}`, {
      method: 'DELETE',
      headers: bearer(ALICE),
    });
    expect(unknown.status).toBe(404);
  });

  it('takes a role to offer, and answers its refusals with codes of their own', async () => {
    await withdrawAll();
    const role = { kind: 'tenant', roleId: '0c000000-0000-4000-8000-000000000001' };
    const send = (body: object) =>
      invite('role@example.test', ALICE, { email: 'role@example.test', locale: 'en', ...body });
    for (const [error, status, code] of [
      [new RoleNotAllowedError(), 403, 'role-not-allowed'],
      [new RoleNotFoundError(), 409, 'role-gone'],
    ] as const) {
      await withChecks(
        { ...DEFAULT_CHECKS, mayGiveRole: () => Promise.reject(error) },
        async () => {
          const refused = await send({ role });
          expect(refused.status).toBe(status);
          expect(await refused.json()).toMatchObject({ code });
        },
      );
    }
    expect((await send({ role: 'owner' })).status).toBe(400);
    expect((await send({ role: { ...role, key: 'owner' } })).status).toBe(400);
    const created = await send({ role });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ role });
    const listed = await fetch(`${base}${invitationsRoute}`, { headers: bearer(ALICE) });
    expect(await listed.json()).toMatchObject({ items: [{ role }] });
  });

  it('answers 409 when the members and open invitations fill the plan', async () => {
    await withdrawAll();
    // Alice is the only member: one more seat.
    await withChecks({ ...DEFAULT_CHECKS, memberLimit: () => Promise.resolve(2) }, async () => {
      expect((await invite('first@example.test')).status).toBe(201);
      const full = await invite('second@example.test');
      expect(full.status).toBe(409);
      const refused = (await full.json()) as { detail: string; code: string };
      expect(refused.detail).toMatch(/no more members/);
      expect(refused.code).toBe('plan-limit');
    });
  });

  it('answers 409 with a code of its own when the invitations of the day are used up', async () => {
    const create = vi.spyOn(invitationStore, 'create').mockResolvedValue({ status: 'budget' });
    try {
      const refused = await invite('late@example.test');
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code: 'daily-limit' });
    } finally {
      create.mockRestore();
    }
  });

  it('answers 403 without tenancy.members.manage, when entitlement refuses, or the tenant is not active', async () => {
    await withdrawAll();
    const sent = mailer.sent.length;
    expect((await invite('someone@example.test', BOB)).status).toBe(403);
    expect((await invite('someone@example.test', NOBODY)).status).toBe(403);
    const mine = await invite('mine@example.test');
    const { id } = (await mine.json()) as { id: string };
    const byBob = await fetch(`${base}${invitationsRoute}/${id}`, {
      method: 'DELETE',
      headers: bearer(BOB),
    });
    expect(byBob.status).toBe(403);
    expect((await resend(id, BOB)).status).toBe(403);
    expect((await resend(id, NOBODY)).status).toBe(403);
    await withChecks(
      {
        ...DEFAULT_CHECKS,
        memberLimit: () => Promise.reject(new MembersForbiddenError('the plan')),
      },
      async () => {
        expect((await invite('someone@example.test')).status).toBe(403);
      },
    );
    members.inactive.add(ATLAS.id);
    try {
      expect((await invite('someone@example.test')).status).toBe(403);
    } finally {
      members.inactive.delete(ATLAS.id);
    }
    expect(mailer.sent.length).toBe(sent + 1);
  });

  it('reaches no invitation through another tenant’s path', async () => {
    await withdrawAll();
    const { id } = (await (await invite('atlas-only@example.test')).json()) as { id: string };
    // Alice is a member of Boreas without its members permissions: the path's tenant decides.
    const elsewhere = await fetch(`${base}/tenants/${BOREAS.id}/invitations/${id}`, {
      method: 'DELETE',
      headers: bearer(ALICE),
    });
    expect(elsewhere.status).toBe(403);
    expect(
      (await fetch(`${base}/tenants/${BOREAS.id}/invitations`, { headers: bearer(ALICE) })).status,
    ).toBe(403);
    const atlas = (await (
      await fetch(`${base}${invitationsRoute}`, { headers: bearer(ALICE) })
    ).json()) as { items: { id: string }[] };
    expect(atlas.items.map((each) => each.id)).toContain(id);
    // A stranger to Atlas reads none of them.
    expect((await fetch(`${base}${invitationsRoute}`, { headers: bearer(NOBODY) })).status).toBe(
      403,
    );
  });

  it('answers 503 when the plan cannot be read or the email is not sent, and keeps no invitation', async () => {
    await withdrawAll();
    await withChecks(
      {
        ...DEFAULT_CHECKS,
        memberLimit: () => Promise.reject(new MembersUnavailableError('down')),
      },
      async () => {
        expect((await invite('someone@example.test')).status).toBe(503);
      },
    );
    mailer.fail = true;
    try {
      expect((await invite('someone@example.test')).status).toBe(503);
    } finally {
      mailer.fail = false;
    }
    await expect(invitationStore.list(ATLAS.id, NOW)).resolves.toEqual([]);
  });

  it('refuses an invitation to a user with another address, or none verified, and keeps it open', async () => {
    await withdrawAll();
    await invite(`${NOBODY}@example.test`);
    const token = lastToken();
    const other = await accept(token, BOB);
    expect(other.status).toBe(403);
    expect(((await other.json()) as { detail: string }).detail).toMatch(/another email address/);
    expect((await accept(token, 'unverified-user')).status).toBe(403);
    await expect(invitationStore.list(ATLAS.id, NOW)).resolves.toHaveLength(1);
  });

  it('answers 404 alike for a forged, unknown or malformed token, and 401 without one', async () => {
    for (const token of ['not-a-token', `${ATLAS.id}.${'x'.repeat(43)}`]) {
      const response = await accept(token, BOB);
      expect(response.status).toBe(404);
    }
    const anonymous = await fetch(`${base}/invitations/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'not-a-token' }),
    });
    expect(anonymous.status).toBe(401);
  });

  it.each([
    ['an address that is none', { email: 'not-an-address', locale: 'en' }],
    ['an unknown language', { email: 'someone@example.test', locale: 'fr' }],
    ['a role out of shape', { email: 'a@example.test', locale: 'en', role: 'owner' }],
  ])('answers 400 for an invitation with %s', async (_case, body) => {
    expect((await invite('', ALICE, body)).status).toBe(400);
  });

  it('answers 400 for an accept without a token, or with more', async () => {
    expect((await accept('', BOB, {})).status).toBe(400);
    expect((await accept('', BOB, { token: 'x', tenantId: ATLAS.id })).status).toBe(400);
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
