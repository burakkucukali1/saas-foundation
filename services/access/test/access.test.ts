import { beforeEach, describe, expect, it } from 'vitest';
import {
  AccessConflictError,
  AccessDeniedError,
  accessUseCases,
  NotFoundError,
  type AccessUseCases,
} from '../src/application/access.ts';
import {
  ASSIGNMENTS_CHANGED,
  ASSIGNMENTS_CHANGED_V2,
  ROLE_CHANGED,
  ROLE_CHANGED_V2,
  roleChanged,
} from '../src/application/events.ts';
import { AccessRuleError, type Role, type RoleRef, type Scope } from '../src/domain/access.ts';
import {
  ADMIN,
  ASSIGNMENTS_MANAGE,
  ASSIGNMENTS_READ,
  idSequence,
  MEMBER,
  named,
  NOW,
  OTHER_TENANT,
  OWNER,
  READ,
  REMOVED,
  REPORTS,
  ROLES_MANAGE,
  ROLES_READ,
  CATALOG_PERMISSIONS,
  STRANGER,
  TENANT,
  testCatalog,
  WRITE,
} from './support/fixtures.ts';
import { inMemoryAccessStore, type InMemoryAccessStore } from './support/in-memory-access-store.ts';

const ADMINS: Role = {
  id: '0c0c0c0c-0000-4000-8000-00000000000c',
  key: 'admins',
  names: named('admins'),
  permissions: [ASSIGNMENTS_MANAGE, ASSIGNMENTS_READ, READ, ROLES_MANAGE, ROLES_READ],
  createdAt: NOW,
};
const LEGACY: Role = {
  id: '0d0d0d0d-0000-4000-8000-00000000000d',
  key: 'legacy',
  names: named('legacy'),
  permissions: [READ, REMOVED],
  createdAt: NOW,
};
const OTHER_TENANT_ROLE: Role = {
  id: '0e0e0e0e-0000-4000-8000-00000000000e',
  key: 'readers',
  names: named('readers'),
  permissions: [READ],
  createdAt: NOW,
};

let store: InMemoryAccessStore;
let access: AccessUseCases;
const seedEvent = roleChanged(ADMINS.id, 'seed', NOW);
const OWNER_ROLE_REF: RoleRef = { kind: 'system', key: 'owner' };
const LEGACY_REF: RoleRef = { kind: 'tenant', roleId: LEGACY.id };
const OWNER_ASSIGNMENT = 'a0000000-0000-4000-8000-000000000001';
const PLAIN_ROLE = '0c0c0c0c-0000-4000-8000-000000000040';
const ADMIN_ASSIGNMENT = 'a0000000-0000-4000-8000-000000000002';
const OTHER_OWNER_ASSIGNMENT = 'a0000000-0000-4000-8000-000000000003';

function assign(
  tenantId: string,
  id: string,
  subject: string,
  role: RoleRef,
  scope: Scope = { kind: 'tenant' },
) {
  store.join(tenantId, subject);
  return store.addAssignment(tenantId, { id, subject, role, scope, createdAt: NOW }, [seedEvent]);
}

beforeEach(async () => {
  store = inMemoryAccessStore();
  access = accessUseCases({ store, catalog: testCatalog, clock: () => NOW, newId: idSequence() });
  await store.addRole(TENANT, ADMINS, seedEvent);
  await store.addRole(TENANT, LEGACY, seedEvent);
  await store.addRole(OTHER_TENANT, OTHER_TENANT_ROLE, seedEvent);
  await assign(TENANT, OWNER_ASSIGNMENT, OWNER, OWNER_ROLE_REF);
  await assign(TENANT, ADMIN_ASSIGNMENT, ADMIN, { kind: 'tenant', roleId: ADMINS.id });
  // The owner is the owner of the other tenant too: only the tenant of the path may count.
  await assign(OTHER_TENANT, OTHER_OWNER_ASSIGNMENT, OWNER, OWNER_ROLE_REF);
  store.events.length = 0;
});

describe('decisions', () => {
  it('deny by default: a subject without assignments may do nothing', async () => {
    expect(await access.decide(STRANGER, TENANT, { permission: READ })).toBe(false);
  });

  it('deny everything to who is no member (any more), the owner’s role included', async () => {
    store.leave(TENANT, OWNER);
    for (const permission of [READ, ROLES_READ, ROLES_MANAGE]) {
      expect(await access.decide(OWNER, TENANT, { permission })).toBe(false);
    }
    expect(await access.permissionsOf(OWNER, TENANT)).toEqual([]);
    const ofItem = { permission: READ, resource: { type: 'item', id: '7' } };
    expect(await access.decide(OWNER, TENANT, ofItem)).toBe(false);
    await expect(access.listRoles(OWNER, TENANT)).rejects.toThrow(AccessDeniedError);
    await expect(access.listAssignments(OWNER, TENANT, {})).rejects.toThrow(AccessDeniedError);
    await expect(access.checkAssignment(OWNER, TENANT, LEGACY_REF)).rejects.toThrow(
      AccessDeniedError,
    );
    await expect(
      access.createRole(OWNER, TENANT, { names: named('late'), permissions: [READ] }, 'r'),
    ).rejects.toThrow(AccessDeniedError);
    // The other tenant, where they still are one, is not affected.
    expect(await access.decide(OWNER, OTHER_TENANT, { permission: READ })).toBe(true);
  });

  it('allows the system owner every permission of the catalog, and nothing outside it', async () => {
    for (const permission of [READ, WRITE, REPORTS, ROLES_MANAGE]) {
      expect(await access.decide(OWNER, TENANT, { permission })).toBe(true);
    }
    expect(await access.decide(OWNER, TENANT, { permission: REMOVED })).toBe(false);
  });

  it('never carries an assignment into another tenant', async () => {
    // A member there too: only the role must not follow.
    store.join(OTHER_TENANT, ADMIN);
    expect(await access.decide(ADMIN, TENANT, { permission: READ })).toBe(true);
    expect(await access.decide(ADMIN, OTHER_TENANT, { permission: READ })).toBe(false);
  });

  it('follows a tenant role’s permissions', async () => {
    expect(await access.decide(ADMIN, TENANT, { permission: READ })).toBe(true);
    expect(await access.decide(ADMIN, TENANT, { permission: WRITE })).toBe(false);
  });
});

describe('roles', () => {
  it('lists the tenant’s roles with the permissions the catalog no longer has flagged', async () => {
    const roles = (await access.listRoles(ADMIN, TENANT)).items;
    expect(roles.map(({ key, unknownPermissions }) => ({ key, unknownPermissions }))).toEqual([
      { key: 'admins', unknownPermissions: [] },
      { key: 'legacy', unknownPermissions: [REMOVED] },
    ]);
  });

  it('offers every permission of the catalog for a role, not only those of the system roles', async () => {
    const narrowOwner = accessUseCases({
      store,
      catalog: { ...testCatalog, systemRolePermissions: () => [ROLES_READ] },
      clock: () => NOW,
      newId: idSequence(),
    });
    await expect(narrowOwner.listRoles(ADMIN, TENANT)).resolves.toMatchObject({
      permissions: CATALOG_PERMISSIONS,
    });
  });

  it('refuses to list roles without access.roles.read', async () => {
    await expect(access.listRoles(STRANGER, TENANT)).rejects.toThrow(AccessDeniedError);
    await expect(access.listRoles(ADMIN, OTHER_TENANT)).rejects.toThrow(AccessDeniedError);
  });

  it('creates a role and reports it for the audit trail only: nobody holds it, so no decision changed', async () => {
    const role = await access.createRole(
      ADMIN,
      TENANT,
      { names: named('readers'), permissions: [READ] },
      'req-1',
    );
    expect(role).toMatchObject({
      key: 'readers-00000000',
      names: named('readers'),
      permissions: [READ],
      unknownPermissions: [],
    });
    expect((await access.listRoles(ADMIN, TENANT)).items.map((each) => each.key)).toContain(
      'readers-00000000',
    );
    expect(store.events).toEqual([
      {
        type: ROLE_CHANGED_V2,
        tenantId: TENANT,
        correlationId: 'req-1',
        occurredAt: NOW,
        payload: {
          roleId: role.id,
          change: 'created',
          after: { name: 'readers-00000000', names: named('readers'), permissions: [READ] },
          changedBy: ADMIN,
        },
      },
    ]);
  });

  it('refuses a role with a permission the caller does not hold (no escalation)', async () => {
    await expect(
      access.createRole(ADMIN, TENANT, { names: named('writers'), permissions: [WRITE] }, 'req-1'),
    ).rejects.toThrow(AccessDeniedError);
    expect(store.events).toEqual([]);
  });

  it('refuses a second role of the same name, in one language and in another case too', async () => {
    for (const names of [named('admins'), { ...named('chiefs'), de: 'Admins' }]) {
      await expect(
        access.createRole(OWNER, TENANT, { names, permissions: [READ] }, 'req-1'),
      ).rejects.toThrow(AccessConflictError);
    }
  });

  it('refuses to delete a role with more than the caller holds (no escalation)', async () => {
    const writers = await access.createRole(
      OWNER,
      TENANT,
      {
        names: named('writers'),
        permissions: [WRITE],
      },
      'req-1',
    );
    store.events.length = 0;
    await expect(access.deleteRole(ADMIN, TENANT, writers.id, 'req-2')).rejects.toThrow(
      AccessDeniedError,
    );
    expect((await access.listRoles(ADMIN, TENANT)).items.map((each) => each.id)).toContain(
      writers.id,
    );
    expect(store.events).toEqual([]);
  });

  it('cannot delete a role of another tenant, even as owner of both', async () => {
    await expect(access.deleteRole(OWNER, OTHER_TENANT, ADMINS.id, 'req-2')).rejects.toThrow(
      NotFoundError,
    );
    expect(await access.decide(ADMIN, TENANT, { permission: READ })).toBe(true);
  });

  it('deletes a role with its assignments, and reports it with what the role was', async () => {
    await access.deleteRole(OWNER, TENANT, ADMINS.id, 'req-2');
    expect(await access.decide(ADMIN, TENANT, { permission: READ })).toBe(false);
    expect(store.events).toEqual([
      expect.objectContaining({ type: ROLE_CHANGED, payload: { roleId: ADMINS.id } }),
      expect.objectContaining({
        type: ROLE_CHANGED_V2,
        correlationId: 'req-2',
        payload: {
          roleId: ADMINS.id,
          change: 'deleted',
          // Sorted, whatever the order the store holds them in.
          before: {
            name: 'admins',
            names: named('admins'),
            permissions: [...ADMINS.permissions].sort(),
          },
          changedBy: OWNER,
        },
      }),
    ]);
    await expect(access.deleteRole(OWNER, TENANT, ADMINS.id, 'req-3')).rejects.toThrow(
      NotFoundError,
    );
  });

  it('refuses a deletion when the role changed after the checks were made', async () => {
    // The use case read an older version: its checks, and the reported "before", would be wrong.
    const stale = accessUseCases({
      store: { ...store, findRole: () => Promise.resolve({ ...LEGACY, permissions: [READ] }) },
      catalog: testCatalog,
      clock: () => NOW,
      newId: idSequence(),
    });
    await expect(stale.deleteRole(OWNER, TENANT, LEGACY.id, 'req-2')).rejects.toThrow(
      AccessConflictError,
    );
    expect(await store.findRole(TENANT, LEGACY.id)).toEqual(LEGACY);
    expect(store.events).toEqual([]);
  });

  it('answers a role deleted by someone else after the checks as not found', async () => {
    const raced = accessUseCases({
      store: { ...store, removeRole: () => Promise.resolve('missing' as const) },
      catalog: testCatalog,
      clock: () => NOW,
      newId: idSequence(),
    });
    await expect(raced.deleteRole(OWNER, TENANT, LEGACY.id, 'req-2')).rejects.toThrow(
      NotFoundError,
    );
    expect(store.events).toEqual([]);
  });

  it('deletes a role holding a permission the catalog dropped, and reports it as it was', async () => {
    await access.deleteRole(OWNER, TENANT, LEGACY.id, 'req-2');
    expect(store.events).toEqual([
      expect.objectContaining({ type: ROLE_CHANGED, payload: { roleId: LEGACY.id } }),
      expect.objectContaining({
        type: ROLE_CHANGED_V2,
        payload: {
          roleId: LEGACY.id,
          change: 'deleted',
          before: { name: 'legacy', names: named('legacy'), permissions: [READ, REMOVED] },
          changedBy: OWNER,
        },
      }),
    ]);
  });
});

describe('editing a role', () => {
  it('renames it, replaces its permissions, and reports it so cached decisions are forgotten', async () => {
    const readers = await access.createRole(
      OWNER,
      TENANT,
      {
        names: named('readers'),
        permissions: [READ],
      },
      'req-1',
    );
    await assign(TENANT, 'a0000000-0000-4000-8000-000000000009', MEMBER, {
      kind: 'tenant',
      roleId: readers.id,
    });
    store.events.length = 0;
    const edited = await access.updateRole(
      OWNER,
      TENANT,
      readers.id,
      { names: named('writers'), permissions: [WRITE, READ, WRITE] },
      'req-7',
    );
    expect(edited).toMatchObject({
      id: readers.id,
      key: readers.key,
      names: named('writers'),
      permissions: [READ, WRITE],
      createdAt: readers.createdAt,
    });
    expect(await access.decide(MEMBER, TENANT, { permission: WRITE })).toBe(true);
    expect(store.events).toEqual([
      expect.objectContaining({
        type: ROLE_CHANGED,
        tenantId: TENANT,
        correlationId: 'req-7',
        payload: { roleId: readers.id },
      }),
      expect.objectContaining({
        type: ROLE_CHANGED_V2,
        tenantId: TENANT,
        correlationId: 'req-7',
        payload: {
          roleId: readers.id,
          change: 'updated',
          // The key stays when every name changes.
          before: { name: readers.key, names: named('readers'), permissions: [READ] },
          after: { name: readers.key, names: named('writers'), permissions: [READ, WRITE] },
          changedBy: OWNER,
        },
      }),
    ]);
  });

  it('refuses to add a permission the caller does not hold (no escalation)', async () => {
    const readers = await access.createRole(
      ADMIN,
      TENANT,
      {
        names: named('readers'),
        permissions: [READ],
      },
      'req-1',
    );
    store.events.length = 0;
    await expect(
      access.updateRole(
        ADMIN,
        TENANT,
        readers.id,
        { names: named('readers'), permissions: [READ, WRITE] },
        'r',
      ),
    ).rejects.toThrow(AccessDeniedError);
    expect((await store.findRole(TENANT, readers.id))?.permissions).toEqual([READ]);
    expect(store.events).toEqual([]);
  });

  it('refuses to change a role that grants more than the caller holds, even to narrow it', async () => {
    const writers = await access.createRole(
      OWNER,
      TENANT,
      {
        names: named('writers'),
        permissions: [WRITE],
      },
      'req-1',
    );
    store.events.length = 0;
    await expect(
      access.updateRole(
        ADMIN,
        TENANT,
        writers.id,
        { names: named('writers'), permissions: [READ] },
        'r',
      ),
    ).rejects.toThrow(AccessDeniedError);
    expect((await store.findRole(TENANT, writers.id))?.permissions).toEqual([WRITE]);
    expect(store.events).toEqual([]);
  });

  it('refuses to edit without access.roles.manage', async () => {
    // Reading roles is not enough: MEMBER may read them, and holds READ, but may not manage them.
    const viewers = await access.createRole(
      OWNER,
      TENANT,
      {
        names: named('viewers'),
        permissions: [READ, ROLES_READ],
      },
      'req-1',
    );
    await assign(TENANT, 'a0000000-0000-4000-8000-000000000008', MEMBER, {
      kind: 'tenant',
      roleId: viewers.id,
    });
    store.events.length = 0;
    await expect(
      access.updateRole(
        MEMBER,
        TENANT,
        viewers.id,
        { names: named('viewers'), permissions: [READ] },
        'r',
      ),
    ).rejects.toThrow(AccessDeniedError);
    expect(store.events).toEqual([]);
    await expect(
      access.updateRole(
        STRANGER,
        TENANT,
        ADMINS.id,
        { names: named('x'), permissions: [READ] },
        'r',
      ),
    ).rejects.toThrow(AccessDeniedError);
    await expect(
      access.updateRole(
        ADMIN,
        OTHER_TENANT,
        OTHER_TENANT_ROLE.id,
        { names: named('x'), permissions: [READ] },
        'r',
      ),
    ).rejects.toThrow(AccessDeniedError);
  });

  it('refuses a name another role of the tenant has', async () => {
    await expect(
      access.updateRole(
        OWNER,
        TENANT,
        LEGACY.id,
        { names: named('admins'), permissions: [READ] },
        'r',
      ),
    ).rejects.toThrow(AccessConflictError);
    expect(store.events).toEqual([]);
  });

  it('cannot reach a role of another tenant, nor one that does not exist', async () => {
    await expect(
      access.updateRole(
        OWNER,
        TENANT,
        OTHER_TENANT_ROLE.id,
        { names: named('x'), permissions: [READ] },
        'r',
      ),
    ).rejects.toThrow(NotFoundError);
    expect((await store.findRole(OTHER_TENANT, OTHER_TENANT_ROLE.id))?.key).toBe('readers');
    await expect(
      access.updateRole(
        OWNER,
        TENANT,
        '00000000-0000-4000-8000-0000000000ff',
        { names: named('x'), permissions: [READ] },
        'r',
      ),
    ).rejects.toThrow(NotFoundError);
    expect(store.events).toEqual([]);
  });

  it('reports nothing when the edit changes nothing', async () => {
    const same = await access.updateRole(
      OWNER,
      TENANT,
      ADMINS.id,
      { names: named('admins'), permissions: [...ADMINS.permissions].reverse() },
      'r',
    );
    expect(same.permissions).toEqual(ADMINS.permissions);
    expect(store.events).toEqual([]);
  });

  it('refuses an edit when the role changed after the checks were made', async () => {
    // The use case read an older version of the role: its checks must not apply to the newer one.
    const stale = accessUseCases({
      store: { ...store, findRole: () => Promise.resolve({ ...ADMINS, permissions: [READ] }) },
      catalog: testCatalog,
      clock: () => NOW,
      newId: idSequence(),
    });
    await expect(
      stale.updateRole(
        OWNER,
        TENANT,
        ADMINS.id,
        { names: named('renamed'), permissions: [READ] },
        'r',
      ),
    ).rejects.toThrow(AccessConflictError);
    expect((await store.findRole(TENANT, ADMINS.id))?.permissions).toEqual(ADMINS.permissions);
    expect(store.events).toEqual([]);
  });

  it('cleans a role of permissions the catalog dropped: they grant nothing, so they are not required', async () => {
    expect(LEGACY.permissions).toContain(REMOVED);
    const cleaned = await access.updateRole(
      OWNER,
      TENANT,
      LEGACY.id,
      { names: LEGACY.names, permissions: [READ] },
      'r',
    );
    expect(cleaned).toMatchObject({ permissions: [READ], unknownPermissions: [] });
    expect(store.events).toEqual([
      expect.objectContaining({ type: ROLE_CHANGED }),
      expect.objectContaining({
        type: ROLE_CHANGED_V2,
        payload: {
          roleId: LEGACY.id,
          change: 'updated',
          before: { name: 'legacy', names: named('legacy'), permissions: [READ, REMOVED] },
          after: { name: 'legacy', names: named('legacy'), permissions: [READ] },
          changedBy: OWNER,
        },
      }),
    ]);
  });

  it('checks the new name and permissions as for a new role', async () => {
    for (const input of [
      { names: named(' '), permissions: [READ] },
      { names: { en: 'English only' }, permissions: [READ] },
      { names: named('empty'), permissions: [] },
      { names: named('unknown'), permissions: [REMOVED] },
    ]) {
      await expect(access.updateRole(OWNER, TENANT, ADMINS.id, input, 'r')).rejects.toThrow(
        AccessRuleError,
      );
    }
    expect(store.events).toEqual([]);
  });
});

describe('assignments', () => {
  it('gives a role and reports the subject whose decisions changed', async () => {
    const assignment = await access.createAssignment(
      ADMIN,
      TENANT,
      { subject: MEMBER, role: { kind: 'tenant', roleId: LEGACY.id }, scope: { kind: 'tenant' } },
      'req-4',
    );
    expect(assignment).toMatchObject({ subject: MEMBER, createdAt: NOW });
    // It counts once they are a member, and no earlier (docs/adr/0067).
    expect(await access.decide(MEMBER, TENANT, { permission: READ })).toBe(false);
    store.join(TENANT, MEMBER);
    expect(await access.decide(MEMBER, TENANT, { permission: READ })).toBe(true);
    expect(store.events).toEqual([
      expect.objectContaining({
        tenantId: TENANT,
        type: ASSIGNMENTS_CHANGED,
        payload: { subject: MEMBER },
        correlationId: 'req-4',
      }),
      // For the audit trail: which role, and who gave it (docs/adr/0061).
      expect.objectContaining({
        tenantId: TENANT,
        type: ASSIGNMENTS_CHANGED_V2,
        payload: {
          change: 'given',
          subject: MEMBER,
          role: { roleId: LEGACY.id, key: LEGACY.key, names: LEGACY.names },
          changedBy: ADMIN,
        },
        correlationId: 'req-4',
      }),
    ]);
  });

  it('gives a role for one resource only', async () => {
    store.join(TENANT, MEMBER);
    await access.createAssignment(
      ADMIN,
      TENANT,
      {
        subject: MEMBER,
        role: { kind: 'tenant', roleId: LEGACY.id },
        scope: { kind: 'resource', type: 'item', id: '7' },
      },
      'req-5',
    );
    const item = (id: string) => ({ permission: READ, resource: { type: 'item', id } });
    expect(await access.decide(MEMBER, TENANT, item('7'))).toBe(true);
    expect(await access.decide(MEMBER, TENANT, item('8'))).toBe(false);
    expect(await access.decide(MEMBER, TENANT, { permission: READ })).toBe(false);
    expect(store.events.at(-1)?.payload).toMatchObject({
      change: 'given',
      resource: { type: 'item', id: '7' },
    });
  });

  it('refuses to give a role with more than the caller holds (no escalation)', async () => {
    await expect(
      access.createAssignment(
        ADMIN,
        TENANT,
        { subject: MEMBER, role: { kind: 'system', key: 'owner' }, scope: { kind: 'tenant' } },
        'req-6',
      ),
    ).rejects.toThrow(AccessDeniedError);
  });

  it('refuses to give a role for a wider scope than the caller holds it', async () => {
    // Manages assignments tenant-wide, but reads only item 7.
    const managers = await access.createRole(
      OWNER,
      TENANT,
      {
        names: named('managers'),
        permissions: [ASSIGNMENTS_MANAGE],
      },
      'req-1',
    );
    const readers = await access.createRole(
      OWNER,
      TENANT,
      {
        names: named('readers'),
        permissions: [READ],
      },
      'req-1',
    );
    await assign(TENANT, 'a0000000-0000-4000-8000-000000000010', MEMBER, {
      kind: 'tenant',
      roleId: managers.id,
    });
    await assign(
      TENANT,
      'a0000000-0000-4000-8000-000000000011',
      MEMBER,
      { kind: 'tenant', roleId: readers.id },
      { kind: 'resource', type: 'item', id: '7' },
    );
    const give = (scope: Scope) =>
      access.createAssignment(
        MEMBER,
        TENANT,
        { subject: STRANGER, role: { kind: 'tenant', roleId: readers.id }, scope },
        'req-2',
      );
    await expect(give({ kind: 'tenant' })).rejects.toThrow(AccessDeniedError);
    await expect(give({ kind: 'resource', type: 'item', id: '8' })).rejects.toThrow(
      AccessDeniedError,
    );
    await expect(give({ kind: 'resource', type: 'item', id: '7' })).resolves.toMatchObject({
      subject: STRANGER,
    });
  });

  it('refuses to manage assignments with access.assignments.manage for one resource only', async () => {
    const managers = await access.createRole(
      OWNER,
      TENANT,
      {
        names: named('managers'),
        permissions: [ASSIGNMENTS_MANAGE, READ],
      },
      'req-1',
    );
    await assign(
      TENANT,
      'a0000000-0000-4000-8000-000000000012',
      MEMBER,
      { kind: 'tenant', roleId: managers.id },
      { kind: 'resource', type: 'item', id: '7' },
    );
    await expect(
      access.createAssignment(
        MEMBER,
        TENANT,
        {
          subject: STRANGER,
          role: { kind: 'tenant', roleId: LEGACY.id },
          scope: { kind: 'resource', type: 'item', id: '7' },
        },
        'req-2',
      ),
    ).rejects.toThrow(AccessDeniedError);
  });

  it('refuses a role of another tenant as if it did not exist', async () => {
    await expect(
      access.createAssignment(
        OWNER,
        TENANT,
        {
          subject: MEMBER,
          role: { kind: 'tenant', roleId: OTHER_TENANT_ROLE.id },
          scope: { kind: 'tenant' },
        },
        'req-7',
      ),
    ).rejects.toThrow(NotFoundError);
    expect(await access.decide(MEMBER, OTHER_TENANT, { permission: READ })).toBe(false);
  });

  it('says whether a role could be given, by the same rules, and changes nothing', async () => {
    const check = (caller: string, role: RoleRef) => access.checkAssignment(caller, TENANT, role);
    const admins: RoleRef = { kind: 'tenant', roleId: ADMINS.id };
    await expect(check(ADMIN, admins)).resolves.toBeUndefined();
    // More than the caller holds, or no right to give anything.
    await expect(check(ADMIN, OWNER_ROLE_REF)).rejects.toThrow(AccessDeniedError);
    // The owner role is given by nobody, its holder included (docs/adr/0057).
    await expect(check(OWNER, OWNER_ROLE_REF)).rejects.toThrow(AccessDeniedError);
    await expect(check(STRANGER, admins)).rejects.toThrow(AccessDeniedError);
    await expect(check(OWNER, { kind: 'system', key: 'superuser' })).rejects.toThrow(NotFoundError);
    const elsewhere: RoleRef = { kind: 'tenant', roleId: OTHER_TENANT_ROLE.id };
    await expect(check(OWNER, elsewhere)).rejects.toThrow(NotFoundError);
    // Whoever may give nothing does not learn which roles exist.
    await expect(check(STRANGER, elsewhere)).rejects.toThrow(AccessDeniedError);
    expect(store.events).toEqual([]);
  });

  it('refuses an unknown system role and a duplicate assignment', async () => {
    const give = (role: RoleRef) =>
      access.createAssignment(
        OWNER,
        TENANT,
        { subject: MEMBER, role, scope: { kind: 'tenant' } },
        'req-8',
      );
    await expect(give({ kind: 'system', key: 'superuser' })).rejects.toThrow(NotFoundError);
    await give(LEGACY_REF);
    await expect(give(LEGACY_REF)).rejects.toThrow(AccessConflictError);
  });

  it('refuses to manage assignments without access.assignments.manage', async () => {
    await expect(
      access.createAssignment(
        STRANGER,
        TENANT,
        { subject: STRANGER, role: { kind: 'system', key: 'owner' }, scope: { kind: 'tenant' } },
        'req-9',
      ),
    ).rejects.toThrow(AccessDeniedError);
    await expect(access.listAssignments(STRANGER, TENANT, {})).rejects.toThrow(AccessDeniedError);
  });

  it('lists assignments, of one subject when asked', async () => {
    expect((await access.listAssignments(ADMIN, TENANT, {})).items.map((a) => a.subject)).toEqual([
      OWNER,
      ADMIN,
    ]);
    expect(
      (await access.listAssignments(ADMIN, TENANT, { subject: OWNER })).items.map((a) => a.subject),
    ).toEqual([OWNER]);
    const first = await access.listAssignments(ADMIN, TENANT, { limit: 1 });
    expect(first.items.map((a) => a.subject)).toEqual([OWNER]);
    expect(first.hasMore).toBe(true);
    expect((await access.listAssignments(ADMIN, TENANT, { limit: 2 })).hasMore).toBe(false);
  });

  it('takes a role away and reports it', async () => {
    const assignment = await access.createAssignment(
      ADMIN,
      TENANT,
      { subject: MEMBER, role: { kind: 'tenant', roleId: LEGACY.id }, scope: { kind: 'tenant' } },
      'req-10',
    );
    store.events.length = 0;
    store.join(TENANT, MEMBER);
    expect(await access.decide(MEMBER, TENANT, { permission: READ })).toBe(true);
    await access.deleteAssignment(ADMIN, TENANT, assignment.id, 'req-11');
    expect(await access.decide(MEMBER, TENANT, { permission: READ })).toBe(false);
    expect(store.events).toEqual([
      expect.objectContaining({ type: ASSIGNMENTS_CHANGED, payload: { subject: MEMBER } }),
      expect.objectContaining({
        type: ASSIGNMENTS_CHANGED_V2,
        payload: {
          change: 'taken',
          subject: MEMBER,
          role: { roleId: LEGACY.id, key: LEGACY.key, names: LEGACY.names },
          changedBy: ADMIN,
        },
        correlationId: 'req-11',
      }),
    ]);
  });

  it('refuses to take away a role with more than the caller holds', async () => {
    await expect(
      access.deleteAssignment(ADMIN, TENANT, 'a0000000-0000-4000-8000-000000000001', 'req-12'),
    ).rejects.toThrow(AccessDeniedError);
    expect(await access.decide(OWNER, TENANT, { permission: WRITE })).toBe(true);
  });

  it('cannot reach an assignment from another tenant, even as owner of both', async () => {
    await expect(
      access.deleteAssignment(OWNER, OTHER_TENANT, ADMIN_ASSIGNMENT, 'r'),
    ).rejects.toThrow(NotFoundError);
    expect(await access.decide(ADMIN, TENANT, { permission: READ })).toBe(true);
    await expect(
      access.deleteAssignment(OWNER, TENANT, 'a0000000-0000-4000-8000-0000000000ff', 'r'),
    ).rejects.toThrow(NotFoundError);
  });

  it('keeps the tenant’s last owner, and lets an owner go once another remains', async () => {
    await expect(access.deleteAssignment(OWNER, TENANT, OWNER_ASSIGNMENT, 'r')).rejects.toThrow(
      AccessConflictError,
    );
    expect(await access.decide(OWNER, TENANT, { permission: WRITE })).toBe(true);
    // Two owners: only a tenant of before docs/adr/0057 has them.
    const second = 'a0000000-0000-4000-8000-000000000004';
    await assign(TENANT, second, MEMBER, OWNER_ROLE_REF);
    await access.deleteAssignment(OWNER, TENANT, OWNER_ASSIGNMENT, 'r');
    // A system role has its names in code, and no id.
    expect(store.events.at(-1)?.payload).toEqual({
      change: 'taken',
      subject: OWNER,
      role: { key: 'owner', names: { en: 'Owner', de: 'Inhaber', tr: 'Sahip' } },
      changedBy: OWNER,
    });
    expect(await access.decide(OWNER, TENANT, { permission: WRITE })).toBe(false);
    await expect(access.deleteAssignment(MEMBER, TENANT, second, 'r')).rejects.toThrow(
      AccessConflictError,
    );
  });

  it('lets anyone who manages assignments remove a system role the catalog dropped', async () => {
    await assign(TENANT, 'a0000000-0000-4000-8000-000000000020', MEMBER, {
      kind: 'system',
      key: 'retired',
    });
    await access.deleteAssignment(ADMIN, TENANT, 'a0000000-0000-4000-8000-000000000020', 'r');
    expect(store.events.at(-1)?.payload).toMatchObject({ role: { key: 'retired' } });
    expect((await access.listAssignments(ADMIN, TENANT, { subject: MEMBER })).items).toEqual([]);
  });
});

describe('the one owner (docs/adr/0057)', () => {
  it.each([
    ['tenant-wide', { kind: 'tenant' }],
    ['for one resource', { kind: 'resource', type: 'item', id: '7' }],
  ] as const)(
    'gives the owner role to nobody, %s, not even as the owner',
    async (_where, scope) => {
      for (const subject of [MEMBER, ADMIN, OWNER]) {
        await expect(
          access.createAssignment(OWNER, TENANT, { subject, role: OWNER_ROLE_REF, scope }, 'r'),
        ).rejects.toThrow(AccessDeniedError);
      }
      expect(store.events).toEqual([]);
    },
  );

  it('refuses a tenant role that takes the name of a system role, new or renamed', async () => {
    const input = { names: named('owner'), permissions: [READ] };
    const inTurkish = { ...input, names: { ...named('keepers'), tr: 'SAHİP' } };
    for (const taken of [input, inTurkish, { ...input, names: named('Owner') }]) {
      await expect(access.createRole(OWNER, TENANT, taken, 'r')).rejects.toMatchObject({
        name: 'AccessConflictError',
        reason: 'name-taken',
      });
    }
    await expect(access.updateRole(OWNER, TENANT, ADMINS.id, input, 'r')).rejects.toMatchObject({
      reason: 'name-taken',
    });
    // One named so before the rule gets another name with its next edit.
    await store.addRole(
      TENANT,
      { ...LEGACY, id: PLAIN_ROLE, key: 'owner', names: named('owner') },
      seedEvent,
    );
    await expect(access.updateRole(OWNER, TENANT, PLAIN_ROLE, input, 'r')).rejects.toMatchObject({
      reason: 'name-taken',
    });
    await expect(
      access.updateRole(OWNER, TENANT, PLAIN_ROLE, { ...input, names: named('keepers') }, 'r'),
    ).resolves.toMatchObject({ key: 'owner', names: named('keepers') });
  });
});

describe('a member without a role (docs/adr/0057)', () => {
  beforeEach(() => {
    store.join(TENANT, MEMBER);
  });

  it('reads the roles and who holds them, in its tenant only', async () => {
    await expect(access.listRoles(MEMBER, TENANT)).resolves.toBeDefined();
    await expect(access.listAssignments(MEMBER, TENANT, {})).resolves.toBeDefined();
    await expect(access.listRoles(MEMBER, OTHER_TENANT)).rejects.toThrow(AccessDeniedError);
    await expect(access.listAssignments(MEMBER, OTHER_TENANT, {})).rejects.toThrow(
      AccessDeniedError,
    );
  });

  it('may change nothing', async () => {
    const role = { names: named('helpers'), permissions: [ROLES_READ] };
    const attempts = [
      access.createRole(MEMBER, TENANT, role, 'r'),
      access.updateRole(MEMBER, TENANT, LEGACY.id, role, 'r'),
      access.deleteRole(MEMBER, TENANT, LEGACY.id, 'r'),
      access.createAssignment(
        MEMBER,
        TENANT,
        { subject: MEMBER, role: LEGACY_REF, scope: { kind: 'tenant' } },
        'r',
      ),
      access.deleteAssignment(MEMBER, TENANT, ADMIN_ASSIGNMENT, 'r'),
      access.checkAssignment(MEMBER, TENANT, LEGACY_REF),
    ];
    for (const attempt of attempts) await expect(attempt).rejects.toThrow(AccessDeniedError);
    expect(store.events).toEqual([]);
  });

  it('may not delete or take away a role either that holds only what every member may do', async () => {
    // No escalation would allow it: only the missing permission refuses.
    const role: Role = {
      ...LEGACY,
      id: PLAIN_ROLE,
      key: 'plain',
      names: named('plain'),
      permissions: [ROLES_READ],
    };
    await store.addRole(TENANT, role, seedEvent);
    const assignment = 'a0000000-0000-4000-8000-000000000040';
    await assign(TENANT, assignment, ADMIN, { kind: 'tenant', roleId: PLAIN_ROLE });
    await expect(access.deleteRole(MEMBER, TENANT, PLAIN_ROLE, 'r')).rejects.toThrow(
      AccessDeniedError,
    );
    await expect(access.deleteAssignment(MEMBER, TENANT, assignment, 'r')).rejects.toThrow(
      AccessDeniedError,
    );
    expect(await store.findRole(TENANT, PLAIN_ROLE)).toEqual(role);
    const held = (await access.listAssignments(ADMIN, TENANT, { subject: ADMIN })).items;
    expect(held.map((each) => each.id)).toContain(assignment);
  });
});

describe('permissionsOf', () => {
  it('answers everything the caller may do tenant-wide, and nothing for a stranger', async () => {
    expect(await access.permissionsOf(OWNER, TENANT)).toEqual(CATALOG_PERMISSIONS);
    expect(new Set(await access.permissionsOf(ADMIN, TENANT))).toEqual(new Set(ADMINS.permissions));
    store.join(TENANT, MEMBER);
    expect(await access.permissionsOf(MEMBER, TENANT)).toEqual([ROLES_READ, ASSIGNMENTS_READ]);
    expect(await access.permissionsOf(STRANGER, TENANT)).toEqual([]);
    expect(await access.permissionsOf(ADMIN, OTHER_TENANT)).toEqual([]);
  });

  it('leaves out what is held for one resource only', async () => {
    await assign(TENANT, 'a0000000-0000-4000-8000-000000000030', MEMBER, LEGACY_REF, {
      kind: 'resource',
      type: 'item',
      id: '7',
    });
    expect(await access.permissionsOf(MEMBER, TENANT)).toEqual([ROLES_READ, ASSIGNMENTS_READ]);
  });
});

describe('a change whose caller loses the right while it is under way (docs/adr/0067)', () => {
  const tenantWide = { kind: 'tenant' } as const;
  const readers = { names: named('late readers'), permissions: [READ] };
  const given = { subject: MEMBER, role: LEGACY_REF, scope: tenantWide };

  const everyChange = [
    ['createRole', () => access.createRole(ADMIN, TENANT, readers, 'r')],
    ['updateRole', () => access.updateRole(ADMIN, TENANT, LEGACY.id, readers, 'r')],
    ['deleteRole', () => access.deleteRole(ADMIN, TENANT, LEGACY.id, 'r')],
    ['createAssignment', () => access.createAssignment(ADMIN, TENANT, given, 'r')],
    ['deleteAssignment', () => access.deleteAssignment(ADMIN, TENANT, ADMIN_ASSIGNMENT, 'r')],
  ] as const;

  it.each(everyChange)('goes through while the caller keeps it: %s', async (_name, change) => {
    await change();
    expect(store.events).not.toEqual([]);
  });

  it.each(everyChange)('is refused: %s', async (_name, change) => {
    const taken = Promise.withResolvers<undefined>();
    const other = store.exclusively(TENANT, async (changes) => {
      await taken.promise;
      await changes.removeAssignment(TENANT, ADMIN_ASSIGNMENT, []);
    });
    const attempt = change();
    taken.resolve(undefined);
    await expect(attempt).rejects.toThrow(AccessDeniedError);
    await other;
    expect(store.events).toEqual([]);
    expect(await store.findRole(TENANT, LEGACY.id)).toEqual(LEGACY);
  });
});

describe('beginMemberRemoval', () => {
  it('reserves the removal of a member without roles, after which no role is given to it', async () => {
    await access.beginMemberRemoval(TENANT, MEMBER, 5);
    await expect(
      access.createAssignment(
        OWNER,
        TENANT,
        { subject: MEMBER, role: LEGACY_REF, scope: { kind: 'tenant' } },
        'r',
      ),
    ).rejects.toThrow(AccessConflictError);
    expect((await access.listAssignments(OWNER, TENANT, { subject: MEMBER })).items).toEqual([]);
  });

  it('refuses while the member still holds a role, the last owner included', async () => {
    await expect(access.beginMemberRemoval(TENANT, OWNER, 5)).rejects.toThrow(AccessConflictError);
    await expect(access.beginMemberRemoval(TENANT, ADMIN, 5)).rejects.toThrow(AccessConflictError);
    // Nothing was reserved: roles may still be given.
    await access.createAssignment(
      OWNER,
      TENANT,
      { subject: ADMIN, role: LEGACY_REF, scope: { kind: 'tenant' } },
      'r',
    );
  });

  it('refuses a version that is not newer than the reserved one', async () => {
    await access.beginMemberRemoval(TENANT, MEMBER, 5);
    await expect(access.beginMemberRemoval(TENANT, MEMBER, 5)).rejects.toThrow(AccessConflictError);
  });

  it('reserves in the tenant of the path only', async () => {
    await access.beginMemberRemoval(OTHER_TENANT, MEMBER, 5);
    await access.createAssignment(
      OWNER,
      TENANT,
      { subject: MEMBER, role: LEGACY_REF, scope: { kind: 'tenant' } },
      'r',
    );
  });
});
