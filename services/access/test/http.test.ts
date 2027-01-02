import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accessUseCases } from '../src/application/access.ts';
import { roleChanged } from '../src/application/events.ts';
import { createServiceApp, openApiDocument } from '../src/presentation/http/app.ts';
import { bearer, fakeVerifier, serviceBearer } from './support/fake-verifier.ts';
import {
  ADMIN,
  CATALOG_PERMISSIONS,
  idSequence,
  MEMBER,
  named,
  NOW,
  OTHER_TENANT,
  OWNER,
  READ,
  STRANGER,
  TENANT,
  testCatalog,
  WRITE,
} from './support/fixtures.ts';
import { inMemoryAccessStore } from './support/in-memory-access-store.ts';

// The HTTP layer with the in-memory store and a fake token verifier; the PostgreSQL adapter is
// covered in test-integration/.

let server: Server;
let base: string;
const store = inMemoryAccessStore();

/** A role of the tenant to give, and a member who holds none. */
const HELPERS = { kind: 'tenant', roleId: '0f0f0f0f-0000-4000-8000-00000000000f' } as const;
const PLAIN = 'user-plain';

beforeAll(async () => {
  await store.addRole(
    TENANT,
    {
      id: HELPERS.roleId,
      key: 'helpers',
      names: named('helpers'),
      permissions: [READ],
      createdAt: NOW,
    },
    roleChanged(HELPERS.roleId, 'seed', NOW),
  );
  store.join(TENANT, PLAIN);
  store.join(TENANT, OWNER);
  store.join(TENANT, MEMBER);
  await store.addAssignment(
    TENANT,
    {
      id: 'a0000000-0000-4000-8000-000000000001',
      subject: OWNER,
      role: { kind: 'system', key: 'owner' },
      scope: { kind: 'tenant' },
      createdAt: NOW,
    },
    [roleChanged('a0000000-0000-4000-8000-000000000001', 'seed', NOW)],
  );
  const app = createServiceApp({
    logger: createLogger({ name: 'access-test', level: 'silent' }),
    access: accessUseCases({ store, catalog: testCatalog, clock: () => NOW, newId: idSequence() }),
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

function call(subject: string, method: string, route: string, body?: unknown) {
  return fetch(`${base}${route}`, {
    method,
    headers: { ...bearer(subject), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function decision(subject: string, tenantId: string, body: unknown): Promise<unknown> {
  const response = await call(subject, 'POST', `/v1/tenants/${tenantId}/decisions`, body);
  expect(response.status).toBe(200);
  return response.json();
}

describe('access over HTTP', () => {
  it('decides for the token’s subject', async () => {
    expect(await decision(OWNER, TENANT, { permission: WRITE })).toEqual({ allowed: true });
    expect(await decision(STRANGER, TENANT, { permission: WRITE })).toEqual({ allowed: false });
    expect(await decision(OWNER, OTHER_TENANT, { permission: WRITE })).toEqual({ allowed: false });
  });

  it('answers 409 with a code of its own for the tenant’s last owner', async () => {
    const route = `/v1/tenants/${TENANT}/assignments`;
    const listed = (await (await call(OWNER, 'GET', route)).json()) as {
      items: { id: string; subject: string }[];
    };
    const own = listed.items.find((each) => each.subject === OWNER);
    const refused = await call(OWNER, 'DELETE', `${route}/${own?.id ?? ''}`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'last-owner' });
  });

  it('refuses a subject in the decision body: the caller is always the token’s', async () => {
    const response = await call(STRANGER, 'POST', `/v1/tenants/${TENANT}/decisions`, {
      permission: READ,
      subject: OWNER,
    });
    expect(response.status).toBe(400);
  });

  it('answers whether the caller may give a role: 204, 403, 404, and 400 for no role', async () => {
    const route = `/v1/tenants/${TENANT}/assignment-checks`;
    expect((await call(OWNER, 'POST', route, { role: HELPERS })).status).toBe(204);
    expect((await call(STRANGER, 'POST', route, { role: HELPERS })).status).toBe(403);
    // The owner role is given by nobody (docs/adr/0057).
    const owner = { role: { kind: 'system', key: 'owner' } };
    expect((await call(OWNER, 'POST', route, owner)).status).toBe(403);
    const missing = { role: { kind: 'tenant', roleId: '00000000-0000-4000-8000-0000000000ff' } };
    expect((await call(OWNER, 'POST', route, missing)).status).toBe(404);
    expect((await call(OWNER, 'POST', route, {})).status).toBe(400);
  });

  it('creates a role, gives it, and takes it away again', async () => {
    const role = await call(OWNER, 'POST', `/v1/tenants/${TENANT}/roles`, {
      names: named('readers'),
      permissions: [READ],
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: string };
    expect(role.headers.get('location')).toBe(`/v1/tenants/${TENANT}/roles/${roleId}`);

    const assignment = await call(OWNER, 'POST', `/v1/tenants/${TENANT}/assignments`, {
      subject: MEMBER,
      role: { kind: 'tenant', roleId },
      resource: { type: 'item', id: '7' },
    });
    expect(assignment.status).toBe(201);
    const created = (await assignment.json()) as { id: string };
    expect(created).toMatchObject({
      subject: MEMBER,
      role: { kind: 'tenant', roleId },
      resource: { type: 'item', id: '7' },
    });
    expect(
      await decision(MEMBER, TENANT, { permission: READ, resource: { type: 'item', id: '7' } }),
    ).toEqual({ allowed: true });

    const list = await call(OWNER, 'GET', `/v1/tenants/${TENANT}/assignments?subject=${MEMBER}`);
    expect(await list.json()).toMatchObject({ items: [{ id: created.id }] });

    const removed = await call(OWNER, 'DELETE', `/v1/tenants/${TENANT}/assignments/${created.id}`);
    expect(removed.status).toBe(204);
    expect(
      await decision(MEMBER, TENANT, { permission: READ, resource: { type: 'item', id: '7' } }),
    ).toEqual({ allowed: false });
  });

  it("reserves a removal with POST removals for the tenancy service's own token: 204, then 409 for a role and for the same version", async () => {
    const subject = 'user-leaving';
    const removal = (body: unknown) =>
      fetch(`${base}/v1/tenants/${TENANT}/removals`, {
        method: 'POST',
        headers: { ...serviceBearer('tenancy'), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await removal({ subject, version: 41 })).status).toBe(204);
    expect((await removal({ subject, version: 41 })).status).toBe(409);
    const given = await call(OWNER, 'POST', `/v1/tenants/${TENANT}/assignments`, {
      subject,
      role: HELPERS,
    });
    expect(given.status).toBe(409);
    expect((await removal({ subject: OWNER, version: 42 })).status).toBe(409);
    expect((await removal({ subject, version: 0 })).status).toBe(400);
  });

  it("refuses POST removals to every caller but the tenancy service, the tenant's owner included", async () => {
    const body = JSON.stringify({ subject: 'user-staying', version: 7 });
    const statuses = await Promise.all(
      [bearer(OWNER), bearer(STRANGER), serviceBearer('access')].map(async (headers) => {
        const response = await fetch(`${base}/v1/tenants/${TENANT}/removals`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body,
        });
        await response.body?.cancel();
        return response.status;
      }),
    );
    expect(statuses).toEqual([403, 403, 403]);
    // Nothing was reserved: the owner may still give the subject a role.
    const given = await call(OWNER, 'POST', `/v1/tenants/${TENANT}/assignments`, {
      subject: 'user-staying',
      role: HELPERS,
    });
    expect(given.status).toBe(201);
  });

  it('tells the notifier which subjects hold a permission tenant-wide now (docs/adr/0069)', async () => {
    const ask = async (body: unknown, headers = serviceBearer('notifier'), tenantId = TENANT) =>
      fetch(`${base}/v1/tenants/${tenantId}/permitted-subjects`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    // The owner's role, but for one item only.
    const ofItem = 'user-of-one-item';
    store.join(TENANT, ofItem);
    await store.addAssignment(
      TENANT,
      {
        id: 'a0000000-0000-4000-8000-0000000000aa',
        subject: ofItem,
        role: { kind: 'system', key: 'owner' },
        scope: { kind: 'resource', type: 'item', id: 'item-7' },
        createdAt: NOW,
      },
      [roleChanged('a0000000-0000-4000-8000-0000000000aa', 'seed', NOW)],
    );
    const question = { permission: WRITE, subjects: [OWNER, PLAIN, STRANGER, ofItem, OWNER] };
    const answer = await ask(question);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ subjects: [OWNER] });
    // In another tenant the owner is nobody.
    const elsewhere = await ask(question, serviceBearer('notifier'), OTHER_TENANT);
    expect(await elsewhere.json()).toEqual({ subjects: [] });
    const unknown = await ask({ ...question, permission: 'nothing.at.all' });
    expect(await unknown.json()).toEqual({ subjects: [] });
    expect((await ask({ ...question, subjects: [] })).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, index) => `user-${String(index)}`);
    expect((await ask({ ...question, subjects: many })).status).toBe(400);
  });

  it("refuses what others may do to everyone but the notifier, the tenant's owner included", async () => {
    for (const headers of [
      bearer(OWNER),
      bearer(STRANGER),
      serviceBearer('tenancy'),
      // The client that may manage Keycloak's users is not the one that asks here.
      serviceBearer('notification'),
    ]) {
      const refused = await fetch(`${base}/v1/tenants/${TENANT}/permitted-subjects`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ permission: READ, subjects: [OWNER] }),
      });
      expect(refused.status).toBe(403);
    }
    const anonymous = await fetch(`${base}/v1/tenants/${TENANT}/permitted-subjects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ permission: READ, subjects: [OWNER] }),
    });
    expect(anonymous.status).toBe(401);
  });

  describe('without a permission for it (docs/adr/0057)', () => {
    const roles = `/v1/tenants/${TENANT}/roles`;
    const assignments = `/v1/tenants/${TENANT}/assignments`;
    const role = { names: named('intruders'), permissions: [READ] };
    const changes = [
      ['creating a role', 'POST', roles, role],
      ['editing a role', 'PUT', `${roles}/${HELPERS.roleId}`, role],
      ['deleting a role', 'DELETE', `${roles}/${HELPERS.roleId}`, undefined],
      ['giving a member a role', 'POST', assignments, { subject: PLAIN, role: HELPERS }],
      [
        'taking a role away',
        'DELETE',
        `${assignments}/a0000000-0000-4000-8000-000000000001`,
        undefined,
      ],
      ['offering a role', 'POST', `/v1/tenants/${TENANT}/assignment-checks`, { role: HELPERS }],
    ] as const;

    it.each(changes)('refuses %s with 403, to a member and to a stranger', async (...change) => {
      const [, method, route, body] = change;
      const events = store.events.length;
      for (const caller of [PLAIN, STRANGER]) {
        expect((await call(caller, method, route, body)).status).toBe(403);
      }
      expect(store.events.length).toBe(events);
    });

    it('lets every member read the roles and who holds them, and no stranger', async () => {
      for (const route of [roles, assignments]) {
        expect((await call(PLAIN, 'GET', route)).status).toBe(200);
        expect((await call(STRANGER, 'GET', route)).status).toBe(403);
      }
    });

    it('refuses to make anyone an owner, the owner’s own request included', async () => {
      const given = await call(OWNER, 'POST', assignments, {
        subject: PLAIN,
        role: { kind: 'system', key: 'owner' },
      });
      expect(given.status).toBe(403);
      const renamed = await call(OWNER, 'PUT', `${roles}/${HELPERS.roleId}`, {
        names: named('owner'),
        permissions: [READ],
      });
      expect(renamed.status).toBe(409);
      expect(await renamed.json()).toMatchObject({ code: 'name-taken' });
    });
  });

  it('tells a caller what they may do themselves, and a stranger nothing', async () => {
    const permissionsOf = async (caller: string) => {
      const response = await call(caller, 'GET', `/v1/tenants/${TENANT}/permissions`);
      expect(response.status).toBe(200);
      return ((await response.json()) as { permissions: string[] }).permissions;
    };
    expect(await permissionsOf(OWNER)).toEqual([...CATALOG_PERMISSIONS]);
    expect(await permissionsOf(PLAIN)).toEqual(testCatalog.memberPermissions());
    expect(await permissionsOf(STRANGER)).toEqual([]);
  });

  it('lists the system roles next to the tenant’s, with permissions the catalog dropped flagged', async () => {
    // Stored directly: the API refuses a permission outside the catalog.
    await store.addRole(
      TENANT,
      {
        id: '0d0d0d0d-0000-4000-8000-00000000000d',
        key: 'legacy',
        names: { en: 'Old hands', de: 'Alte Hasen', tr: 'Eskiler' },
        permissions: [READ, 'demo.legacy.purge'],
        createdAt: NOW,
      },
      roleChanged('0d0d0d0d-0000-4000-8000-00000000000d', 'seed', NOW),
    );
    const response = await call(OWNER, 'GET', `/v1/tenants/${TENANT}/roles`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      systemRoles: { key: string; names: Record<string, string> }[];
      permissions: string[];
      items: { key: string; unknownPermissions: string[] }[];
    };
    expect(body.systemRoles).toMatchObject([
      { key: 'owner', names: { en: 'Owner', de: 'Inhaber', tr: 'Sahip' } },
    ]);
    // Every permission of the service's catalog can be chosen: the fictional one here, whose
    // permissions differ from the system roles the answer lists (those of @workspace/contracts).
    expect(body.permissions).toEqual([...CATALOG_PERMISSIONS]);
    expect(body.items.find((role) => role.key === 'legacy')).toMatchObject({
      names: { en: 'Old hands', de: 'Alte Hasen', tr: 'Eskiler' },
      name: 'Old hands',
      unknownPermissions: ['demo.legacy.purge'],
    });
  });

  it('lists at most the requested number of assignments, and says when there are more', async () => {
    const given = await call(OWNER, 'POST', `/v1/tenants/${TENANT}/assignments`, {
      subject: 'user-limit-check',
      role: HELPERS,
    });
    expect(given.status).toBe(201);
    const list = async (limit: number) =>
      (await (
        await call(OWNER, 'GET', `/v1/tenants/${TENANT}/assignments?limit=${String(limit)}`)
      ).json()) as { items: unknown[]; hasMore: boolean };
    expect(await list(1)).toMatchObject({ items: [expect.anything()], hasMore: true });
    expect((await list(500)).hasMore).toBe(false);
    expect((await call(OWNER, 'GET', `/v1/tenants/${TENANT}/assignments?limit=501`)).status).toBe(
      400,
    );
  });

  it.each([
    ['403 without the permission', ADMIN, `/v1/tenants/${TENANT}/roles`, 403],
    [
      '404 for an unknown role',
      OWNER,
      `/v1/tenants/${TENANT}/roles/00000000-0000-4000-8000-0000000000ff`,
      404,
    ],
  ])('answers %s', async (_case, subject, route, status) => {
    const method = route.endsWith('/roles') ? 'GET' : 'DELETE';
    const response = await call(subject, method, route);
    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
  });

  it('deletes a role with DELETE: 204, then 404', async () => {
    const created = await call(OWNER, 'POST', `/v1/tenants/${TENANT}/roles`, {
      names: named('short-lived'),
      permissions: [READ],
    });
    const { id } = (await created.json()) as { id: string };
    const route = `/v1/tenants/${TENANT}/roles/${id}`;
    expect((await call(OWNER, 'DELETE', route)).status).toBe(204);
    expect((await call(OWNER, 'DELETE', route)).status).toBe(404);
  });

  it('answers 409 for a deletion of a role that changed after the checks, and keeps it', async () => {
    const created = await call(OWNER, 'POST', `/v1/tenants/${TENANT}/roles`, {
      names: named('raced'),
      permissions: [READ],
    });
    const role = (await created.json()) as { id: string };
    // The use case reads an older version of the role than the store holds.
    const stale = createServiceApp({
      logger: createLogger({ name: 'access-test', level: 'silent' }),
      access: accessUseCases({
        store: {
          ...store,
          findRole: (tenantId, roleId) =>
            store
              .findRole(tenantId, roleId)
              .then((found) => found && { ...found, permissions: [READ, WRITE] }),
        },
        catalog: testCatalog,
        clock: () => NOW,
        newId: idSequence(),
      }),
      verifier: fakeVerifier,
      readiness: { database: () => Promise.resolve() },
    }).listen(0, '127.0.0.1');
    await new Promise((resolve) => stale.once('listening', resolve));
    try {
      const port = String((stale.address() as AddressInfo).port);
      const response = await fetch(
        `http://127.0.0.1:${port}/v1/tenants/${TENANT}/roles/${role.id}`,
        {
          method: 'DELETE',
          headers: bearer(OWNER),
        },
      );
      expect(response.status).toBe(409);
      expect(response.headers.get('content-type')).toContain('application/problem+json');
    } finally {
      await new Promise((resolve) => stale.close(resolve));
    }
    expect(await store.findRole(TENANT, role.id)).toMatchObject({ names: named('raced') });
  });

  it('answers 409 for a duplicate role and 422 for a permission outside the catalog', async () => {
    const create = (name: string, permissions: string[]) =>
      call(OWNER, 'POST', `/v1/tenants/${TENANT}/roles`, { names: named(name), permissions });
    expect((await create('writers', [WRITE])).status).toBe(201);
    const taken = await create('writers', [WRITE]);
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ code: 'name-taken' });
    expect((await create('purgers', ['demo.legacy.purge'])).status).toBe(422);
  });

  it('takes the one name of an older caller as the name in every language', async () => {
    const roles = `/v1/tenants/${TENANT}/roles`;
    const created = await call(OWNER, 'POST', roles, { name: 'older', permissions: [READ] });
    expect(created.status).toBe(201);
    const role = (await created.json()) as { id: string };
    expect(role).toMatchObject({ name: 'older', names: named('older') });
    const edited = { name: 'older-still', permissions: [READ] };
    const answer = await call(OWNER, 'PUT', `${roles}/${role.id}`, edited);
    expect(await answer.json()).toMatchObject({ name: 'older-still', names: named('older-still') });
  });

  it('keeps every name when an older caller sends back the one it was given', async () => {
    const roles = `/v1/tenants/${TENANT}/roles`;
    const names = { en: 'Shift Lead', de: 'Schichtführung', tr: 'Vardiya Şefi' };
    const created = await call(OWNER, 'POST', roles, { names, permissions: [READ] });
    const { id, name } = (await created.json()) as { id: string; name: string };
    const edited = await call(OWNER, 'PUT', `${roles}/${id}`, { name, permissions: [WRITE] });
    expect(await edited.json()).toMatchObject({ names, permissions: [WRITE] });
  });

  it('takes no key from a caller', async () => {
    const roles = `/v1/tenants/${TENANT}/roles`;
    const body = { names: named('keyless'), permissions: [READ] };
    expect((await call(OWNER, 'POST', roles, { ...body, key: 'mine' })).status).toBe(400);
    const { id } = (await (await call(OWNER, 'POST', roles, body)).json()) as { id: string };
    const edit = await call(OWNER, 'PUT', `${roles}/${id}`, { ...body, key: 'mine' });
    expect(edit.status).toBe(400);
  });

  it('refuses a role without a name in every language: 400, and 422 for a blank one', async () => {
    const create = (names: unknown) =>
      call(OWNER, 'POST', `/v1/tenants/${TENANT}/roles`, { names, permissions: [READ] });
    expect((await create({ en: 'Half', de: 'Halb' })).status).toBe(400);
    expect((await create({ ...named('Whole'), fr: 'Entier' })).status).toBe(400);
    expect((await create({ ...named('Whole'), tr: '' })).status).toBe(400);
    expect((await create({ ...named('Whole'), tr: '  ' })).status).toBe(422);
  });

  it('edits a role’s names and permissions with PUT', async () => {
    const created = await call(OWNER, 'POST', `/v1/tenants/${TENANT}/roles`, {
      names: named('editable'),
      permissions: [READ],
    });
    const { id: roleId, key } = (await created.json()) as { id: string; key: string };
    const route = `/v1/tenants/${TENANT}/roles/${roleId}`;

    const edited = await call(OWNER, 'PUT', route, {
      names: named('edited'),
      permissions: [WRITE, READ],
    });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({
      id: roleId,
      key,
      names: named('edited'),
      permissions: [READ, WRITE],
    });

    await call(OWNER, 'POST', `/v1/tenants/${TENANT}/roles`, {
      names: named('occupied'),
      permissions: [READ],
    });
    const taken = await call(OWNER, 'PUT', route, {
      names: named('occupied'),
      permissions: [READ],
    });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ code: 'name-taken' });
    const outside = await call(OWNER, 'PUT', route, {
      names: named('edited'),
      permissions: ['demo.legacy.purge'],
    });
    expect(outside.status).toBe(422);
    expect((await call(OWNER, 'PUT', route, { names: named('edited') })).status).toBe(400);
    expect(
      (await call(ADMIN, 'PUT', route, { names: named('edited'), permissions: [READ] })).status,
    ).toBe(403);
    const unknown = `/v1/tenants/${TENANT}/roles/00000000-0000-4000-8000-0000000000ff`;
    expect(
      (await call(OWNER, 'PUT', unknown, { names: named('x'), permissions: [READ] })).status,
    ).toBe(404);
  });

  it.each([
    ['POST', `/v1/tenants/${TENANT}/decisions`, undefined],
    ['GET', `/v1/tenants/${TENANT}/roles`, { authorization: 'Bearer expired-token' }],
    ['GET', `/v1/tenants/${TENANT}/assignments`, undefined],
    ['GET', `/v1/tenants/${TENANT}/permissions`, undefined],
    ['POST', `/v1/tenants/${TENANT}/assignment-checks`, undefined],
  ])('answers 401 for %s %s without a valid token', async (method, route, headers) => {
    const response = await fetch(`${base}${route}`, {
      method,
      ...(headers === undefined ? {} : { headers }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer/);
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
