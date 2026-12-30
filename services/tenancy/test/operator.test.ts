import type { AddressInfo } from 'node:net';
import { createLogger } from '@workspace/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { invitationUseCases } from '../src/application/invitations.ts';
import { memberUseCases, type MemberChecks } from '../src/application/members.ts';
import { TENANCY_OPERATOR_ACTIONS } from '@workspace/contracts';
import {
  OPERATOR_ACTIONS,
  operatorUseCases,
  tenantRef,
  type OperatorTenant,
} from '../src/application/operator.ts';
import { tenantUseCases } from '../src/application/tenants.ts';
import { createServiceApp } from '../src/presentation/http/app.ts';
import {
  countingSecrets,
  fakeAccessClient,
  fakeDirectory,
  inMemoryInvitationStore,
  inMemoryMemberStore,
  recordingMailer,
} from './support/fake-members.ts';
import { unusedSelfService } from './support/fake-self-service.ts';
import { bearer, fakeVerifier, serviceBearer } from './support/fake-verifier.ts';
import { ALICE, ATLAS, BOB, BOREAS } from './support/fixtures.ts';
import { inMemoryOperatorDirectory } from './support/in-memory-operator-directory.ts';
import { inMemoryTenantDirectory } from './support/in-memory-tenant-directory.ts';

// The operator's reads over HTTP (docs/adr/0038): only the operator's own client gets an answer, and
// each tenant shown is recorded first. Every test starts its own service.

const NOW = new Date('2026-12-28T10:00:00.000Z');
const FAILED: OperatorTenant = {
  id: '0c0c0c0c-0000-4000-8000-00000000000c',
  slug: 'cirrus-labs',
  name: 'Cirrus Labs',
  placement: 'pool',
  createdAt: new Date('2026-12-16T10:00:00.000Z'),
  status: 'failed',
};
const TENANTS: readonly OperatorTenant[] = [
  { ...BOREAS, status: 'active' },
  FAILED,
  { ...ATLAS, status: 'active' },
];
const MEMBERS = [
  { tenantId: ATLAS.id, subject: ALICE, since: new Date('2026-12-15T10:00:00.000Z') },
  { tenantId: ATLAS.id, subject: BOB, since: new Date('2026-12-16T10:00:00.000Z') },
];
const notAsked: MemberChecks = {
  memberLimit: () => Promise.reject(new Error('not asked here')),
  mayGiveRole: () => Promise.reject(new Error('not asked here')),
  beginRemoval: () => Promise.reject(new Error('not asked here')),
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function world() {
  const directory = inMemoryOperatorDirectory(TENANTS, MEMBERS);
  // Alice may do everything in both tenants: a user's permissions never reach the operator's reads.
  const access = fakeAccessClient(() => true);
  const members = inMemoryMemberStore([]);
  const app = createServiceApp({
    logger: createLogger({ name: 'tenancy-test', level: 'silent' }),
    tenants: tenantUseCases({ tenants: inMemoryTenantDirectory([], []) }),
    members: memberUseCases({
      store: members,
      checks: notAsked,
      directory: fakeDirectory(),
      clock: () => NOW,
    }),
    invitations: invitationUseCases({
      store: inMemoryInvitationStore(members, []),
      checks: notAsked,
      secrets: countingSecrets(),
      mailer: recordingMailer(),
      acceptUrl: () => 'http://localhost/not-asked-here',
      clock: () => NOW,
    }),
    operator: operatorUseCases({ directory, clock: () => NOW }),
    selfService: unusedSelfService,
    access,
    verifier: fakeVerifier,
    readiness: {},
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  closers.push(
    () =>
      new Promise((resolve) =>
        server.close(() => {
          resolve();
        }),
      ),
  );
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const get = (route: string, headers: Record<string, string> = serviceBearer('operator')) =>
    fetch(`${base}${route}`, { headers });
  return { directory, access, get };
}

describe("the operator's reads", () => {
  it('lists every tenant by slug, failed ones too, and records each one it shows', async () => {
    const { get, directory } = await world();
    const response = await get('/operator/tenants?limit=2');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          id: ATLAS.id,
          slug: ATLAS.slug,
          name: ATLAS.name,
          placement: 'pool',
          status: 'active',
          createdAt: ATLAS.createdAt.toISOString(),
        },
        expect.objectContaining({ slug: BOREAS.slug, placement: 'silo' }),
      ],
    });
    expect(directory.recorded).toEqual([
      expect.objectContaining({
        tenantId: ATLAS.id,
        action: 'tenants.list',
        operator: 'operator-service',
        at: NOW,
      }),
      expect.objectContaining({ tenantId: BOREAS.id, action: 'tenants.list' }),
    ]);
  });

  it('pages on from the last slug it showed, and records only the tenants of that page', async () => {
    const { get, directory } = await world();
    const response = await get(`/operator/tenants?limit=2&after=${BOREAS.slug}`);
    expect(await response.json()).toEqual({
      items: [expect.objectContaining({ slug: FAILED.slug, status: 'failed' })],
    });
    expect(directory.recorded.map(({ tenantId }) => tenantId)).toEqual([FAILED.id]);
  });

  it('shows a page of up to 100 tenants without a limit', async () => {
    const { get } = await world();
    const response = await get('/operator/tenants');
    const { items } = (await response.json()) as { items: { slug: string }[] };
    expect(items.map(({ slug }) => slug)).toEqual([ATLAS.slug, BOREAS.slug, FAILED.slug]);
  });

  it('shows a tenant by its slug or its id, and records it', async () => {
    const { get, directory } = await world();
    const bySlug = await get(`/operator/tenants/${ATLAS.slug}`);
    const byId = await get(`/operator/tenants/${ATLAS.id.toUpperCase()}`);
    expect(bySlug.status).toBe(200);
    expect(await byId.json()).toEqual(await bySlug.json());
    expect(directory.recorded.map(({ tenantId, action }) => [tenantId, action])).toEqual([
      [ATLAS.id, 'tenant.show'],
      [ATLAS.id, 'tenant.show'],
    ]);
  });

  it("lists a tenant's members, oldest first, and records it", async () => {
    const { get, directory } = await world();
    const response = await get(`/operator/tenants/${ATLAS.id}/members`);
    expect(await response.json()).toEqual({
      items: [
        { subject: ALICE, since: '2026-12-15T10:00:00.000Z' },
        { subject: BOB, since: '2026-12-16T10:00:00.000Z' },
      ],
    });
    expect(directory.recorded).toEqual([
      expect.objectContaining({ tenantId: ATLAS.id, action: 'members.list' }),
    ]);
  });

  it('answers 404 for a tenant that does not exist, and records nothing', async () => {
    const { get, directory } = await world();
    const missing = '0d0d0d0d-0000-4000-8000-00000000000d';
    expect((await get('/operator/tenants/no-such-tenant')).status).toBe(404);
    expect((await get(`/operator/tenants/${missing}`)).status).toBe(404);
    expect((await get(`/operator/tenants/${missing}/members`)).status).toBe(404);
    expect(directory.recorded).toEqual([]);
  });

  it('answers 400 for a reference that is neither a slug nor an id', async () => {
    const { get, directory } = await world();
    expect((await get('/operator/tenants/Not_A_Slug')).status).toBe(400);
    expect(directory.recorded).toEqual([]);
  });

  it.each(['limit=0', 'limit=101', 'limit=ten', 'after=Not_A_Slug'])(
    'answers 400 for a page asked with %s',
    async (query) => {
      const { get, directory } = await world();
      expect((await get(`/operator/tenants?${query}`)).status).toBe(400);
      expect(directory.recorded).toEqual([]);
    },
  );

  it.each([
    '/operator/tenants',
    `/operator/tenants/${ATLAS.slug}`,
    `/operator/tenants/${ATLAS.id}/members`,
  ])('shows nothing at %s when the record cannot be written', async (route) => {
    const { get, directory } = await world();
    directory.failRecording = true;
    const response = await get(route);
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).not.toContain(ATLAS.slug);
    expect(body).not.toContain(ALICE);
  });

  it('names the actions its event contract names', () => {
    expect([...OPERATOR_ACTIONS]).toEqual([...TENANCY_OPERATOR_ACTIONS]);
  });
});

describe('who may call the operator reads', () => {
  const routes = [
    '/operator/tenants',
    `/operator/tenants/${ATLAS.slug}`,
    `/operator/tenants/${ATLAS.id}/members`,
  ];

  it.each(routes)('refuses %s to a user who may do everything in the tenant', async (route) => {
    const { get, directory } = await world();
    expect((await get(route, bearer(ALICE))).status).toBe(403);
    expect(directory.recorded).toEqual([]);
  });

  it.each(routes)("refuses %s to another service's own token", async (route) => {
    const { get } = await world();
    expect((await get(route, serviceBearer('tenancy'))).status).toBe(403);
  });

  it.each(routes)('answers 401 for %s without a token', async (route) => {
    const { get } = await world();
    expect((await get(route, {})).status).toBe(401);
  });
});

describe('a tenant reference', () => {
  it('is an id (in lowercase) or a slug, and nothing else', () => {
    expect(tenantRef(ATLAS.id.toUpperCase())).toEqual({ id: ATLAS.id });
    expect(tenantRef(ATLAS.slug)).toEqual({ slug: ATLAS.slug });
    expect(tenantRef('Not_A_Slug')).toBeUndefined();
  });
});
