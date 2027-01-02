import path from 'node:path';
import { LOCALES } from '@workspace/contracts';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { OUTBOX_RELAY_SETTING } from '@workspace/messaging';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AccessConflictError,
  AccessDeniedError,
  accessUseCases,
  NotFoundError,
  type AccessChanges,
} from '../src/application/access.ts';
import {
  assignmentsChanged,
  assignmentsChangedV2,
  roleChanged,
  roleChangedV2,
} from '../src/application/events.ts';
import { SERVICE_NAME } from '../src/config.ts';
import type { Assignment, Role } from '../src/domain/access.ts';
import { membershipUseCases } from '../src/application/memberships.ts';
import { contractsCatalog } from '../src/catalog.ts';
import { postgresAccessStore } from '../src/infrastructure/postgres-access-store.ts';
import { postgresMembershipWriter } from '../src/infrastructure/postgres-membership-writer.ts';
import { lockTenant } from '../src/infrastructure/tenant-lock.ts';
import { named } from '../test/support/fixtures.ts';

// The PostgreSQL adapter against a real database, migrated by the service's own migrations and used
// through the app role, as in production. Each test starts from empty tables.

const logger = createLogger({ name: 'access-it', level: 'silent' });
let postgres: TestPostgres | undefined;
let appPool: pg.Pool | undefined;
let migratorPool: pg.Pool | undefined;

function app(): pg.Pool {
  if (appPool === undefined) throw new Error('no app pool');
  return appPool;
}

function migrator(): pg.Pool {
  if (migratorPool === undefined) throw new Error('no migrator pool');
  return migratorPool;
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  const migratorUrl = postgres.connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME);
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: migratorUrl,
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  migratorPool = createPool({
    connectionString: migratorUrl,
    applicationName: 'access-it',
    logger,
  });
  appPool = createPool({
    connectionString: postgres.connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: 'access-it',
    logger,
  });
});

afterAll(async () => {
  await appPool?.end();
  await migratorPool?.end();
  await postgres?.stop();
});

beforeEach(async () => {
  await migrator().query('TRUNCATE assignments, roles, outbox, membership_versions');
});

// Fictional tenants and users.
const TENANT_A = '0a0a0a0a-0000-4000-8000-00000000000a';
const TENANT_B = '0b0b0b0b-0000-4000-8000-00000000000b';
const ALICE = 'user-alice';
const NOW = new Date('2026-12-15T10:00:00.000Z');

function role(n: number, name: string, permissions: string[] = ['demo.items.read']): Role {
  return {
    id: `0c000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    key: name,
    names: named(name),
    permissions,
    createdAt: NOW,
  };
}

function assignment(n: number, rest: Pick<Assignment, 'role' | 'scope'>): Assignment {
  return {
    id: `0a000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    subject: ALICE,
    createdAt: new Date(NOW.getTime() + n * 1000),
    ...rest,
  };
}

const store = () => postgresAccessStore(app());
const addRole = (tenantId: string, item: Role) =>
  store().addRole(
    tenantId,
    item,
    roleChangedV2({ change: 'created', after: item }, ALICE, 'req', NOW),
  );
/** The events of a role's deletion: both versions, as the use case writes them. */
const deletedEvents = (item: Role) => [
  roleChanged(item.id, 'req', NOW),
  roleChangedV2({ change: 'deleted', before: item }, ALICE, 'req', NOW),
];
/** The events of an assignment given or taken: both versions, as the use case writes them. */
const assignmentEvents = (change: 'given' | 'taken', item: Assignment, role: Role) => [
  assignmentsChanged(item.subject, 'req', NOW),
  assignmentsChangedV2({ change, assignment: item, role }, ALICE, 'req', NOW),
];
/** Empties the outbox, so a test counts only the events of what it does after its setup. */
const clearOutbox = () => migrator().query('TRUNCATE outbox');
const addAssignment = (tenantId: string, item: Assignment) =>
  store().addAssignment(tenantId, item, [assignmentsChanged(item.subject, 'req-test', NOW)]);

/** The outbox as the relay sees it (all tenants). */
async function outbox(): Promise<{ tenant_id: string; type: string; payload: unknown }[]> {
  return withSettingsTransaction(app(), { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<{ tenant_id: string; type: string; payload: unknown }>(
      'SELECT tenant_id, type, payload FROM outbox ORDER BY occurred_at, type',
    );
    return rows;
  });
}

/**
 * Waits until two sessions wait for a row or unique-key lock: the locks of a transaction. Any other
 * ungranted lock in the database (autovacuum's on a table, say) does not count. If one of `pending`
 * fails first (a connection that could not be opened, say), the wait fails with that error, not
 * with `what` after 10 s.
 */
async function untilBothWait(pending: readonly Promise<unknown>[], what: string): Promise<void> {
  let failure: { error: unknown } | undefined;
  for (const work of pending) {
    work.catch((error: unknown) => {
      failure ??= { error };
    });
  }
  const started = Date.now();
  for (;;) {
    if (failure !== undefined) throw failure.error;
    const { rows } = await migrator().query<{ waiting: number }>(
      `SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
       WHERE NOT granted AND locktype IN ('transactionid', 'tuple')`,
    );
    if ((rows[0]?.waiting ?? 0) >= 2) return;
    if (Date.now() - started > 10_000) throw new Error(`The ${what} never waited.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('postgresAccessStore', () => {
  it('stores roles and assignments and reads them back unchanged', async () => {
    const readers = role(1, 'readers', ['demo.items.read', 'demo.legacy.purge']);
    await addRole(TENANT_A, readers);
    const tenantWide = assignment(1, {
      role: { kind: 'tenant', roleId: readers.id },
      scope: { kind: 'tenant' },
    });
    const ofItem = assignment(2, {
      role: { kind: 'system', key: 'owner' },
      scope: { kind: 'resource', type: 'item', id: 'item-7' },
    });
    await addAssignment(TENANT_A, tenantWide);
    await addAssignment(TENANT_A, ofItem);

    await expect(store().listRoles(TENANT_A)).resolves.toEqual([readers]);
    await expect(store().findRole(TENANT_A, readers.id)).resolves.toEqual(readers);
    await expect(store().listAssignments(TENANT_A, {})).resolves.toEqual([tenantWide, ofItem]);
    await expect(store().findAssignment(TENANT_A, ofItem.id)).resolves.toEqual(ofItem);
    await expect(store().grantsOf(TENANT_A, ALICE)).resolves.toEqual({
      // An assignment alone makes no member: only the tenancy service's events do.
      member: false,
      assignments: expect.arrayContaining([
        { role: tenantWide.role, permissions: readers.permissions, scope: tenantWide.scope },
        { role: ofItem.role, permissions: undefined, scope: ofItem.scope },
      ]) as unknown,
    });
  });

  it('reads membership and roles of many subjects at once, each its own, of this tenant only', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    const reader = { kind: 'tenant', roleId: readers.id } as const;
    const owner = { kind: 'system', key: 'owner' } as const;
    const everywhere = { kind: 'tenant' } as const;
    const item = { kind: 'resource', type: 'item', id: 'item-7' } as const;
    const given: [string, Pick<Assignment, 'role' | 'scope'>][] = [
      ['user-stranger', { role: reader, scope: everywhere }],
      ['user-reader', { role: reader, scope: everywhere }],
      ['user-owner', { role: owner, scope: everywhere }],
      ['user-of-item', { role: reader, scope: item }],
      ['user-left', { role: reader, scope: everywhere }],
    ];
    for (const [index, [subject, rest]] of given.entries()) {
      await addAssignment(TENANT_A, { ...assignment(index + 1, rest), subject });
    }
    await withTenantTransaction(app(), TENANT_A, async (client) => {
      const memberships = postgresMembershipWriter(client, TENANT_A);
      for (const subject of ['reader', 'owner', 'of-item', 'without-role', 'left']) {
        await memberships.recordMembership(`user-${subject}`, 1, true);
      }
      await memberships.recordMembership('user-left', 2, false);
    });
    const subjects = [...given.map(([subject]) => subject), 'user-without-role', 'user-unknown'];
    const { permissions } = readers;

    expect([...(await store().grantsOfAll(TENANT_A, subjects))]).toEqual([
      // A role without a membership: the store says both, the decision gives nothing.
      [
        'user-stranger',
        { member: false, assignments: [{ role: reader, permissions, scope: everywhere }] },
      ],
      [
        'user-reader',
        { member: true, assignments: [{ role: reader, permissions, scope: everywhere }] },
      ],
      [
        'user-owner',
        { member: true, assignments: [{ role: owner, permissions: undefined, scope: everywhere }] },
      ],
      ['user-of-item', { member: true, assignments: [{ role: reader, permissions, scope: item }] }],
      [
        'user-left',
        { member: false, assignments: [{ role: reader, permissions, scope: everywhere }] },
      ],
      ['user-without-role', { member: true, assignments: [] }],
      ['user-unknown', { member: false, assignments: [] }],
    ]);
    const elsewhere = await store().grantsOfAll(TENANT_B, subjects);
    expect([...elsewhere.values()]).toEqual(
      subjects.map(() => ({ member: false, assignments: [] })),
    );
  });

  it('writes each change’s event to the outbox in the same transaction, and none for a refused one', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    await expect(addRole(TENANT_A, role(2, 'readers'))).rejects.toMatchObject({
      name: 'AccessConflictError',
      reason: 'name-taken',
    });
    const given = assignment(1, {
      role: { kind: 'tenant', roleId: readers.id },
      scope: { kind: 'tenant' },
    });
    await store().addAssignment(TENANT_A, given, assignmentEvents('given', given, readers));
    const taken = assignmentEvents('taken', given, readers);
    await store().removeAssignment(TENANT_A, given.id, taken);
    await expect(store().removeAssignment(TENANT_A, given.id, taken)).resolves.toBe('missing');
    await store().removeRole(TENANT_A, readers, [
      roleChanged(readers.id, 'req', NOW),
      roleChangedV2({ change: 'deleted', before: readers }, ALICE, 'req', NOW),
    ]);
    const state = { name: 'readers', names: named('readers'), permissions: readers.permissions };
    const roleOfEvent = { roleId: readers.id, key: readers.key, names: readers.names };
    // The same occurred_at for all: the outbox is sorted by type, then by payload.
    expect(
      (await outbox()).toSorted((a, b) =>
        `${a.type}${JSON.stringify(a.payload)}`.localeCompare(
          `${b.type}${JSON.stringify(b.payload)}`,
        ),
      ),
    ).toEqual([
      { tenant_id: TENANT_A, type: 'access.assignments.changed.v1', payload: { subject: ALICE } },
      { tenant_id: TENANT_A, type: 'access.assignments.changed.v1', payload: { subject: ALICE } },
      {
        tenant_id: TENANT_A,
        type: 'access.assignments.changed.v2',
        payload: { change: 'given', subject: ALICE, role: roleOfEvent, changedBy: ALICE },
      },
      {
        tenant_id: TENANT_A,
        type: 'access.assignments.changed.v2',
        payload: { change: 'taken', subject: ALICE, role: roleOfEvent, changedBy: ALICE },
      },
      { tenant_id: TENANT_A, type: 'access.role.changed.v1', payload: { roleId: readers.id } },
      {
        tenant_id: TENANT_A,
        type: 'access.role.changed.v2',
        payload: { roleId: readers.id, change: 'created', after: state, changedBy: ALICE },
      },
      {
        tenant_id: TENANT_A,
        type: 'access.role.changed.v2',
        payload: { roleId: readers.id, change: 'deleted', before: state, changedBy: ALICE },
      },
    ]);
  });

  it.each([
    ['its permissions', { permissions: ['demo.items.read', 'demo.items.write'] }],
    ['its name in one language', { names: { ...named('readers'), tr: 'okurlar' } }],
  ])(
    'deletes a role only while it is the version the checks were made against: not after a change of %s',
    async (_what, change) => {
      const readers = role(1, 'readers');
      await addRole(TENANT_A, readers);
      const changed = { ...readers, ...change };
      await store().updateRole(TENANT_A, readers, changed, []);
      await clearOutbox();
      // Checked against the older version: its "before" would not be what is deleted.
      await expect(store().removeRole(TENANT_A, readers, deletedEvents(readers))).resolves.toBe(
        'stale',
      );
      await expect(store().findRole(TENANT_A, readers.id)).resolves.toEqual(changed);
      expect(await outbox()).toEqual([]);
    },
  );

  it('lets only one of a deletion and an edit of the same version at the same time succeed', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    const wider = { ...readers, permissions: ['demo.items.read', 'demo.items.write'] };
    await clearOutbox();
    // A third transaction holds the row until both wait on it, so they truly overlap: a deletion
    // by id alone would delete the edited role and report the old one as its "before".
    const [updated, removed] = await withTenantTransaction(app(), TENANT_A, async (blocker) => {
      await blocker.query('SELECT id FROM roles FOR UPDATE');
      const pending = [
        store().updateRole(TENANT_A, readers, wider, [roleChanged(readers.id, 'req', NOW)]),
        store().removeRole(TENANT_A, readers, deletedEvents(readers)),
      ] as const;
      await untilBothWait(pending, 'deletion and edit');
      return pending;
    });
    const results = [await updated, await removed];
    // Either the edit came first (the deletion is stale) or the deletion (the edit finds nothing).
    expect([
      ['updated', 'stale'],
      ['missing', 'removed'],
    ]).toContainEqual(results);
    await expect(store().findRole(TENANT_A, readers.id)).resolves.toEqual(
      results[0] === 'updated' ? wider : undefined,
    );
    // One change's events only.
    expect((await outbox()).map((row) => row.type).toSorted()).toEqual(
      results[0] === 'updated'
        ? ['access.role.changed.v1']
        : ['access.role.changed.v1', 'access.role.changed.v2'],
    );
  });

  it('refuses an assignment to a role of another tenant, as if the role did not exist', async () => {
    const readersOfA = role(1, 'readers');
    await addRole(TENANT_A, readersOfA);
    await expect(
      addAssignment(
        TENANT_B,
        assignment(1, {
          role: { kind: 'tenant', roleId: readersOfA.id },
          scope: { kind: 'tenant' },
        }),
      ),
    ).rejects.toThrow(NotFoundError);
    await expect(store().grantsOf(TENANT_B, ALICE)).resolves.toEqual({
      member: false,
      assignments: [],
    });
  });

  it('refuses the cross-tenant reference in the database itself (composite foreign key)', async () => {
    const readersOfA = role(1, 'readers');
    await addRole(TENANT_A, readersOfA);
    await expect(
      withTenantTransaction(app(), TENANT_B, (client) =>
        client.query(
          `INSERT INTO assignments (tenant_id, id, subject, role_id, created_at)
           VALUES ($1, gen_random_uuid(), $2, $3, now())`,
          [TENANT_B, ALICE, readersOfA.id],
        ),
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('refuses the same role for the same scope twice, the tenant scope included', async () => {
    const owner = { kind: 'system', key: 'owner' } as const;
    await addAssignment(TENANT_A, assignment(1, { role: owner, scope: { kind: 'tenant' } }));
    await expect(
      addAssignment(TENANT_A, assignment(2, { role: owner, scope: { kind: 'tenant' } })),
    ).rejects.toThrow(AccessConflictError);
    // Another scope is another assignment.
    await addAssignment(
      TENANT_A,
      assignment(3, { role: owner, scope: { kind: 'resource', type: 'item', id: 'item-7' } }),
    );
    expect(await store().listAssignments(TENANT_A, { subject: ALICE })).toHaveLength(2);
    expect(await store().listAssignments(TENANT_A, { limit: 1 })).toHaveLength(1);
  });

  it('refuses the same tenant role twice for the same subject and scope', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    const given = {
      role: { kind: 'tenant', roleId: readers.id },
      scope: { kind: 'tenant' },
    } as const;
    await addAssignment(TENANT_A, assignment(1, given));
    await expect(addAssignment(TENANT_A, assignment(2, given))).rejects.toThrow(
      AccessConflictError,
    );
  });

  it.each(LOCALES)(
    'refuses a second role of the same name in one language, whatever the case: %s',
    async (locale) => {
      await addRole(TENANT_A, role(1, 'readers'));
      const other = role(2, 'writers');
      const names = { ...other.names, [locale]: 'READERS' };
      await expect(addRole(TENANT_A, { ...other, names })).rejects.toMatchObject({
        name: 'AccessConflictError',
        reason: 'name-taken',
      });
    },
  );

  it('folds the Turkish I and İ as Turkish does, and other letters beyond ASCII too', async () => {
    const add = (n: number, names: Record<string, string>) => {
      const each = role(n, `role-${String(n)}`);
      return addRole(TENANT_A, { ...each, names: { ...each.names, ...names } });
    };
    await add(1, { tr: 'ışık' });
    await expect(add(2, { tr: 'IŞIK' })).rejects.toMatchObject({ reason: 'name-taken' });
    await add(3, { tr: 'ilik', de: 'Übung' });
    await expect(add(4, { tr: 'İLİK' })).rejects.toMatchObject({ reason: 'name-taken' });
    await expect(add(5, { de: 'ÜBUNG' })).rejects.toMatchObject({ reason: 'name-taken' });
    // Two words in Turkish.
    await expect(add(6, { tr: 'ILIK' })).resolves.toBeUndefined();
  });

  it('reads, edits and deletes a role an instance of the version before made, without names', async () => {
    const readers = role(1, 'readers');
    const old = { ...readers, permissions: ['demo.items.read'] };
    await withTenantTransaction(app(), TENANT_A, (client) =>
      client.query(
        `INSERT INTO roles (tenant_id, id, name, permissions, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [TENANT_A, old.id, old.key, old.permissions, old.createdAt],
      ),
    );
    await expect(store().listRoles(TENANT_A)).resolves.toEqual([old]);
    const renamed = { ...old, names: { en: 'Readers', de: 'Leser', tr: 'Okurlar' } };
    await expect(store().updateRole(TENANT_A, old, renamed, [])).resolves.toBe('updated');
    await expect(store().findRole(TENANT_A, old.id)).resolves.toEqual(renamed);
    await expect(store().removeRole(TENANT_A, renamed, [])).resolves.toBe('removed');
  });

  it('reports a reused id as an error, not as a conflict', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    const error = await addRole(TENANT_A, { ...readers, names: named('writers') }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AccessConflictError);
    expect(String(error)).toMatch(/duplicate key/);
  });

  it('keeps the last tenant-wide owner, while a resource owner may go', async () => {
    const owner = { kind: 'system', key: 'owner' } as const;
    const tenantWide = assignment(1, { role: owner, scope: { kind: 'tenant' } });
    const resourceOwner = assignment(2, {
      role: owner,
      scope: { kind: 'resource', type: 'item', id: 'item-7' },
    });
    await addAssignment(TENANT_A, tenantWide);
    await addAssignment(TENANT_A, resourceOwner);
    await addAssignment(TENANT_B, assignment(3, { role: owner, scope: { kind: 'tenant' } }));
    const remove = (id: string) =>
      store().removeAssignment(TENANT_A, id, [assignmentsChanged(ALICE, 'req', NOW)]);
    await expect(remove(tenantWide.id)).resolves.toBe('last-owner');
    await expect(remove(resourceOwner.id)).resolves.toBe('removed');
    await expect(store().listAssignments(TENANT_A, {})).resolves.toEqual([tenantWide]);
  });

  it('lets only one of two owners removing each other at the same time succeed', async () => {
    const owner = { kind: 'system', key: 'owner' } as const;
    const first = assignment(1, { role: owner, scope: { kind: 'tenant' } });
    const second = {
      ...assignment(2, { role: owner, scope: { kind: 'tenant' } }),
      subject: 'user-bob',
    };
    await addAssignment(TENANT_A, first);
    await addAssignment(TENANT_A, second);
    const remove = (id: string) =>
      store().removeAssignment(TENANT_A, id, [assignmentsChanged(ALICE, 'req', NOW)]);
    // A third transaction holds both owner rows until both removals wait on them, so the two
    // removals truly overlap: without a lock taken before the count, both would count two owners.
    const removals = await withTenantTransaction(app(), TENANT_A, async (blocker) => {
      await blocker.query('SELECT id FROM assignments FOR UPDATE');
      const pending = [remove(first.id), remove(second.id)];
      await untilBothWait(pending, 'removals');
      return pending;
    });
    const results = await Promise.all(removals);
    expect(results.toSorted()).toEqual(['last-owner', 'removed']);
    await expect(store().listAssignments(TENANT_A, {})).resolves.toHaveLength(1);
  });

  it('neither finds nor removes another tenant’s roles and assignments', async () => {
    const readersOfA = role(1, 'readers');
    await addRole(TENANT_A, readersOfA);
    const givenInA = assignment(1, {
      role: { kind: 'tenant', roleId: readersOfA.id },
      scope: { kind: 'tenant' },
    });
    await addAssignment(TENANT_A, givenInA);
    await clearOutbox();
    await expect(store().findRole(TENANT_B, readersOfA.id)).resolves.toBeUndefined();
    await expect(store().findAssignment(TENANT_B, givenInA.id)).resolves.toBeUndefined();
    // Also for a member of both.
    await withTenantTransaction(app(), TENANT_B, (client) =>
      postgresMembershipWriter(client, TENANT_B).recordMembership(ALICE, 1, true),
    );
    await expect(store().grantsOf(TENANT_B, ALICE)).resolves.toEqual({
      member: true,
      assignments: [],
    });
    await expect(
      store().removeAssignment(TENANT_B, givenInA.id, [assignmentsChanged(ALICE, 'req', NOW)]),
    ).resolves.toBe('missing');
    await expect(store().removeRole(TENANT_B, readersOfA, deletedEvents(readersOfA))).resolves.toBe(
      'missing',
    );
    await expect(store().listAssignments(TENANT_A, {})).resolves.toEqual([givenInA]);
    expect(await outbox()).toEqual([]);
  });

  it('edits a role only while it is the version the checks were made against, with its event', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    await addAssignment(
      TENANT_A,
      assignment(1, { role: { kind: 'tenant', roleId: readers.id }, scope: { kind: 'tenant' } }),
    );
    const writers = { ...readers, names: named('writers'), permissions: ['demo.items.write'] };
    const event = roleChanged(readers.id, 'req-edit', NOW);

    await expect(store().updateRole(TENANT_A, readers, writers, [event])).resolves.toBe('updated');
    await expect(store().findRole(TENANT_A, readers.id)).resolves.toEqual(writers);
    await expect(store().grantsOf(TENANT_A, ALICE)).resolves.toMatchObject({
      assignments: [{ permissions: ['demo.items.write'] }],
    });
    // A second edit made against the old version must not overwrite the first.
    await expect(
      store().updateRole(TENANT_A, readers, { ...readers, names: named('other') }, [event]),
    ).resolves.toBe('stale');
    await expect(store().findRole(TENANT_A, readers.id)).resolves.toEqual(writers);
    await expect(store().updateRole(TENANT_B, writers, readers, [event])).resolves.toBe('missing');
    await expect(store().findRole(TENANT_A, readers.id)).resolves.toEqual(writers);
    expect((await outbox()).filter((row) => row.type === 'access.role.changed.v1')).toEqual([
      { tenant_id: TENANT_A, type: 'access.role.changed.v1', payload: { roleId: readers.id } },
    ]);
  });

  it('sees a change of the permissions alone as a newer version', async () => {
    const readers = role(1, 'readers', ['demo.items.read']);
    await addRole(TENANT_A, readers);
    const wider = { ...readers, permissions: ['demo.items.read', 'demo.items.write'] };
    const event = roleChanged(readers.id, 'req', NOW);
    await expect(store().updateRole(TENANT_A, readers, wider, [event])).resolves.toBe('updated');
    await expect(
      store().updateRole(TENANT_A, readers, { ...readers, names: named('renamed') }, [event]),
    ).resolves.toBe('stale');
    await expect(store().findRole(TENANT_A, readers.id)).resolves.toEqual(wider);
  });

  it('lets only one of two edits of the same version at the same time succeed', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    const edits = [
      { ...readers, names: named('first') },
      { ...readers, names: named('second') },
    ];
    await clearOutbox();
    // A third transaction holds the row until both edits wait on it, so they truly overlap: an
    // edit that read the role and then replaced it by id alone would overwrite the other.
    const updates = await withTenantTransaction(app(), TENANT_A, async (blocker) => {
      await blocker.query('SELECT id FROM roles FOR UPDATE');
      const pending = edits.map((next) =>
        store().updateRole(TENANT_A, readers, next, [roleChanged(readers.id, 'req', NOW)]),
      );
      await untilBothWait(pending, 'edits');
      return pending;
    });
    const results = await Promise.all(updates);
    expect(results.toSorted()).toEqual(['stale', 'updated']);
    const winner = edits[results.indexOf('updated')];
    await expect(store().findRole(TENANT_A, readers.id)).resolves.toEqual(winner);
    expect(await outbox()).toHaveLength(1);
  });

  it('reports a role deleted in the same tenant as missing, with no event', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    await clearOutbox();
    await store().removeRole(TENANT_A, readers, [roleChanged(readers.id, 'req', NOW)]);
    await expect(
      store().updateRole(TENANT_A, readers, { ...readers, names: named('gone') }, [
        roleChanged(readers.id, 'req', NOW),
      ]),
    ).resolves.toBe('missing');
    expect(await outbox()).toHaveLength(1);
  });

  it('refuses to rename a role to a name the tenant uses, and writes no event', async () => {
    const readers = role(1, 'readers');
    const writers = role(2, 'writers');
    await addRole(TENANT_A, readers);
    await addRole(TENANT_A, writers);
    await addRole(TENANT_B, role(3, 'auditors'));
    await clearOutbox();
    await expect(
      store().updateRole(TENANT_A, readers, { ...readers, names: named('writers') }, [
        roleChanged(readers.id, 'req', NOW),
      ]),
    ).rejects.toThrow(AccessConflictError);
    // Names are unique per tenant only.
    await expect(
      store().updateRole(TENANT_A, readers, { ...readers, names: named('auditors') }, [
        roleChanged(readers.id, 'req', NOW),
      ]),
    ).resolves.toBe('updated');
    expect(await outbox()).toHaveLength(1);
  });

  it('deletes a role with its assignments', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    await addAssignment(
      TENANT_A,
      assignment(1, { role: { kind: 'tenant', roleId: readers.id }, scope: { kind: 'tenant' } }),
    );
    await expect(
      store().removeRole(TENANT_A, readers, [roleChanged(readers.id, 'req', NOW)]),
    ).resolves.toBe('removed');
    await expect(store().listAssignments(TENANT_A, {})).resolves.toEqual([]);
    await expect(
      store().removeRole(TENANT_A, readers, [roleChanged(readers.id, 'req', NOW)]),
    ).resolves.toBe('missing');
  });
});

describe('the roles and assignments tables', () => {
  it.each([
    ['no name in one language', { en: 'Readers', de: 'Leser' }],
    ['an empty name', { ...named('Readers'), tr: '' }],
    ['a name that is too long', { ...named('Readers'), de: 'x'.repeat(64) }],
    ['null for a name', { ...named('Readers'), en: null }],
    ['a number for a name', { ...named('Readers'), en: 7 }],
    ['a list for its names', ['Readers']],
  ])('refuse a role with %s', async (_case, names) => {
    await expect(
      withTenantTransaction(app(), TENANT_A, (client) =>
        client.query(
          `INSERT INTO roles (tenant_id, id, name, names, permissions, created_at)
           VALUES ($1, gen_random_uuid(), 'broken', $2, ARRAY['demo.items.read'], now())`,
          [TENANT_A, JSON.stringify(names)],
        ),
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it.each([
    ['a two-dimensional array', "ARRAY[ARRAY['demo.items.read']]"],
    ['a NULL entry', 'ARRAY[NULL]::text[]'],
    ['an empty string', "ARRAY['']"],
    ['no permission', "'{}'::text[]"],
  ])('refuse a role whose permissions hold %s', async (_case, permissions) => {
    await expect(
      withTenantTransaction(app(), TENANT_A, (client) =>
        client.query(
          `INSERT INTO roles (tenant_id, id, name, permissions, created_at)
           VALUES ($1, gen_random_uuid(), 'broken', ${permissions}, now())`,
          [TENANT_A],
        ),
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it('are read by a runtime role that is neither their owner nor BYPASSRLS, under FORCE row-level security', async () => {
    expect(await rowSecurityProblems(app())).toEqual([]);
    await expect(app().query('TRUNCATE assignments')).rejects.toThrow(/permission denied/);
  });

  it('return only the current tenant’s rows to a query without a tenant filter', async () => {
    await addRole(TENANT_A, role(1, 'atlas'));
    await addRole(TENANT_B, role(2, 'boreas'));
    const unfiltered = (tenantId: string) =>
      withTenantTransaction(app(), tenantId, async (client) =>
        (await client.query<{ name: string }>('SELECT name FROM roles')).rows.map((r) => r.name),
      );
    expect(await unfiltered(TENANT_A)).toEqual(['atlas']);
    expect(await unfiltered(TENANT_B)).toEqual(['boreas']);
  });

  it('return zero rows and accept no writes without a tenant context', async () => {
    await addAssignment(
      TENANT_A,
      assignment(1, { role: { kind: 'system', key: 'owner' }, scope: { kind: 'tenant' } }),
    );
    expect((await app().query('SELECT id FROM assignments')).rows).toEqual([]);
    await expect(
      app().query(
        `INSERT INTO assignments (tenant_id, id, subject, system_role, created_at)
         VALUES ($1, gen_random_uuid(), $2, 'owner', now())`,
        [TENANT_A, 'user-mallory'],
      ),
    ).rejects.toThrow(/row-level security policy/);
    const deleted = await app().query('DELETE FROM assignments');
    expect(deleted.rowCount).toBe(0);
  });

  it('refuses an assignment with both kinds of role, or half a scope', async () => {
    const readers = role(1, 'readers');
    await addRole(TENANT_A, readers);
    const insert = (systemRole: string | null, roleId: string | null, scopeType: string | null) =>
      withTenantTransaction(app(), TENANT_A, (client) =>
        client.query(
          `INSERT INTO assignments (tenant_id, id, subject, system_role, role_id, scope_type, created_at)
           VALUES ($1, gen_random_uuid(), $2, $3, $4, $5, now())`,
          [TENANT_A, ALICE, systemRole, roleId, scopeType],
        ),
      );
    await expect(insert('owner', readers.id, null)).rejects.toThrow(/check constraint/);
    await expect(insert(null, null, null)).rejects.toThrow(/check constraint/);
    await expect(insert('owner', null, 'item')).rejects.toThrow(/check constraint/);
  });
});

// The last owner under concurrency (docs/adr/0031). A member's removal is reserved in this service
// before the tenancy service deletes the membership; the reservation and an assignment lock the
// subject's row, so of the two, the one that comes second sees the first.
describe('reserved removals and the last owner', () => {
  const OWNER_ROLE = { kind: 'system', key: 'owner' } as const;
  const BOB = 'user-bob';
  const CAROL = 'user-carol';
  const memberships = membershipUseCases({
    catalog: contractsCatalog,
    clock: () => NOW,
    newId: () => '0f000000-0000-4000-8000-0000000000f1',
  });

  function ownerOf(n: number, subject: string): Assignment {
    return { ...assignment(n, { role: OWNER_ROLE, scope: { kind: 'tenant' } }), subject };
  }

  async function owners(): Promise<string[]> {
    const all = await store().listAssignments(TENANT_A, {});
    return all
      .filter(
        (each) =>
          each.role.kind === 'system' && each.role.key === 'owner' && each.scope.kind === 'tenant',
      )
      .map((each) => each.subject)
      .toSorted();
  }

  /** Applies tenancy's member.removed as the consumer does, in a tenant transaction. */
  function memberRemoved(subject: string, version: number): Promise<void> {
    return withTenantTransaction(app(), TENANT_A, (client) =>
      memberships.memberRemoved(
        postgresMembershipWriter(client, TENANT_A),
        { subject, version },
        {
          id: '0f000000-0000-4000-8000-0000000000e1',
          correlationId: 'req-test',
        },
      ),
    );
  }

  function memberAdded(subject: string, version: number): Promise<void> {
    return withTenantTransaction(app(), TENANT_A, (client) =>
      memberships.memberAdded(
        postgresMembershipWriter(client, TENANT_A),
        { subject, version },
        {
          id: '0f000000-0000-4000-8000-0000000000e2',
          correlationId: 'req-test',
        },
      ),
    );
  }

  /** Waits until `count` sessions wait for a row or unique-key lock (another's transaction). */
  async function untilWaiting(count: number): Promise<void> {
    const started = Date.now();
    for (;;) {
      const { rows } = await migrator().query<{ waiting: number }>(
        `SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
         WHERE NOT granted AND locktype IN ('transactionid', 'tuple')`,
      );
      if ((rows[0]?.waiting ?? 0) >= count) return;
      if (Date.now() - started > 10_000) throw new Error('The transactions never waited.');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** Settles a promise as 'ok' or the name of the error it rejected with. */
  function outcome(work: Promise<unknown>): Promise<string> {
    return work.then(
      (value) => (typeof value === 'string' ? value : 'ok'),
      (error: unknown) => (error instanceof Error ? error.name : 'error'),
    );
  }

  /**
   * Holds Carol's row in a third transaction, starts `first` and waits until it queues on the
   * row, then starts `second` and waits until it queues too, so both truly overlap in that order.
   */
  async function inOrder(
    first: () => Promise<unknown>,
    second: () => Promise<unknown>,
  ): Promise<[string, string]> {
    const pending = await withTenantTransaction(app(), TENANT_A, async (blocker) => {
      await blocker.query('SELECT 1 FROM membership_versions WHERE subject = $1 FOR UPDATE', [
        CAROL,
      ]);
      const one = outcome(first());
      await untilWaiting(1);
      const two = outcome(second());
      await untilWaiting(2);
      return [one, two] as const;
    });
    return Promise.all(pending);
  }

  const giveCarolOwner = () => addAssignment(TENANT_A, ownerOf(2, CAROL));
  const reserveCarol = () => store().beginRemoval(TENANT_A, CAROL, 4);

  it('gives the owner role first and then refuses the reservation, when the subject has a row', async () => {
    await addAssignment(TENANT_A, ownerOf(1, ALICE));
    await memberAdded(CAROL, 3);
    await expect(inOrder(giveCarolOwner, reserveCarol)).resolves.toEqual(['ok', 'holds-roles']);
    expect(await owners()).toEqual([ALICE, CAROL]);
    // Nothing was reserved: Carol may still be given roles.
    await addAssignment(TENANT_A, {
      ...ownerOf(3, CAROL),
      scope: { kind: 'resource', type: 'item', id: 'i' },
    });
  });

  it('reserves first and then refuses the owner role, when the subject has a row', async () => {
    await addAssignment(TENANT_A, ownerOf(1, ALICE));
    await memberAdded(CAROL, 3);
    await expect(inOrder(reserveCarol, giveCarolOwner)).resolves.toEqual([
      'begun',
      'AccessConflictError',
    ]);
    expect(await owners()).toEqual([ALICE]);
  });

  it('gives an owner role or reserves the removal, never both, before any membership event', async () => {
    await addAssignment(TENANT_A, ownerOf(1, ALICE));
    // The blocker inserts Carol's row and rolls it back once both wait on its unique key.
    const pending: Promise<string>[] = [];
    await expect(
      withTenantTransaction(app(), TENANT_A, async (blocker) => {
        await blocker.query(
          'INSERT INTO membership_versions (tenant_id, subject, version) VALUES ($1, $2, 0)',
          [TENANT_A, CAROL],
        );
        pending.push(
          outcome(addAssignment(TENANT_A, ownerOf(2, CAROL))),
          outcome(store().beginRemoval(TENANT_A, CAROL, 4)),
        );
        await untilWaiting(2);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    const [given, reserved] = await Promise.all(pending);
    expect([given, reserved].toSorted()).toEqual(
      given === 'ok' ? ['holds-roles', 'ok'] : ['AccessConflictError', 'begun'],
    );
  });

  it('keeps an owner in the race ADR 0024 accepted: a role given during a removal, then the giver steps down', async () => {
    // Alice and Bob own the tenant; Carol is a member without roles, being removed.
    await addAssignment(TENANT_A, ownerOf(1, ALICE));
    await addAssignment(TENANT_A, ownerOf(2, BOB));
    await memberAdded(CAROL, 3);
    // Tenancy reserves Carol's removal at the version its member.removed event will carry.
    await expect(store().beginRemoval(TENANT_A, CAROL, 4)).resolves.toBe('begun');
    // Bob gives Carol the owner role in between: refused now (it used to succeed).
    await expect(addAssignment(TENANT_A, ownerOf(3, CAROL))).rejects.toThrow(AccessConflictError);
    // Both other owners step down: the second is refused, as Carol counts for nothing. (That
    // two step-downs that truly overlap cannot both pass is the removeAssignment test above.)
    const remove = (n: number) =>
      store().removeAssignment(TENANT_A, ownerOf(n, '').id, [
        assignmentsChanged(ALICE, 'req', NOW),
      ]);
    await expect(remove(1)).resolves.toBe('removed');
    await expect(remove(2)).resolves.toBe('last-owner');
    // The removal event takes away what Carol holds: nothing. Bob still owns the tenant.
    await memberRemoved(CAROL, 4);
    expect(await owners()).toEqual([BOB]);
  });

  it('ends the reservation with the removal event, so a member added again can be given roles', async () => {
    await expect(store().beginRemoval(TENANT_A, CAROL, 4)).resolves.toBe('begun');
    await memberRemoved(CAROL, 4);
    await addAssignment(TENANT_A, ownerOf(1, CAROL));
    expect(await owners()).toEqual([CAROL]);
  });

  it('changes nothing when the same removal event arrives again after the reservation ended', async () => {
    await expect(store().beginRemoval(TENANT_A, CAROL, 4)).resolves.toBe('begun');
    await memberRemoved(CAROL, 4);
    await addAssignment(TENANT_A, ownerOf(1, CAROL));
    await memberRemoved(CAROL, 4);
    expect(await owners()).toEqual([CAROL]);
  });

  it('keeps a reservation two removals left behind until a newer event, then gives roles again', async () => {
    // Two removals of Carol reserve at 4 and 5; the one at 4 deletes, and its event is stale.
    await expect(store().beginRemoval(TENANT_A, CAROL, 4)).resolves.toBe('begun');
    await expect(store().beginRemoval(TENANT_A, CAROL, 5)).resolves.toBe('begun');
    await memberRemoved(CAROL, 4);
    await expect(addAssignment(TENANT_A, ownerOf(1, CAROL))).rejects.toThrow(AccessConflictError);
    // Carol added again: the newer event ends the reservation.
    await memberAdded(CAROL, 6);
    await addAssignment(TENANT_A, ownerOf(1, CAROL));
    expect(await owners()).toEqual([CAROL]);
  });

  it('keeps the reservation when an older member.added arrives late', async () => {
    await expect(store().beginRemoval(TENANT_A, CAROL, 4)).resolves.toBe('begun');
    await memberAdded(CAROL, 3);
    await expect(addAssignment(TENANT_A, ownerOf(1, CAROL))).rejects.toThrow(AccessConflictError);
    // A newer addition (the member added again) ends it.
    await memberAdded(CAROL, 5);
    await addAssignment(TENANT_A, ownerOf(1, CAROL));
  });

  it('refuses to reserve while the subject holds a role, and for a version already applied', async () => {
    await addAssignment(TENANT_A, ownerOf(1, ALICE));
    await expect(store().beginRemoval(TENANT_A, ALICE, 4)).resolves.toBe('holds-roles');
    // Nothing was reserved: Alice may still be given roles.
    await addAssignment(TENANT_A, {
      ...ownerOf(2, ALICE),
      scope: { kind: 'resource', type: 'item', id: 'i' },
    });
    await memberAdded(CAROL, 7);
    await expect(store().beginRemoval(TENANT_A, CAROL, 6)).resolves.toBe('stale');
  });

  it('reserves within one tenant only', async () => {
    await expect(store().beginRemoval(TENANT_B, CAROL, 4)).resolves.toBe('begun');
    await addAssignment(TENANT_A, ownerOf(1, CAROL));
    await expect(addAssignment(TENANT_B, ownerOf(2, CAROL))).rejects.toThrow(AccessConflictError);
  });
});

// A check and the write it protects, against a change of what was checked (docs/adr/0067). In each
// race the other change is made but not committed when the use case starts.
describe('a change whose caller loses the right meanwhile', () => {
  const BOB = 'user-bob';
  const CAROL = 'user-carol';
  const MANAGERS = role(50, 'managers', [
    'access.assignments.manage',
    'access.roles.manage',
    'access.roles.read',
  ]);
  const VIEWERS = role(51, 'viewers', ['access.roles.read']);
  const BOBS = assignment(50, {
    role: { kind: 'tenant', roleId: MANAGERS.id },
    scope: { kind: 'tenant' },
  });
  const toCarol = {
    subject: CAROL,
    role: { kind: 'tenant', roleId: VIEWERS.id },
    scope: { kind: 'tenant' },
  } as const;
  const access = () =>
    accessUseCases({
      store: store(),
      catalog: contractsCatalog,
      clock: () => NOW,
      newId: () => '0f000000-0000-4000-8000-0000000000f2',
    });

  const inTenant = (work: (writer: ReturnType<typeof postgresMembershipWriter>) => Promise<void>) =>
    withTenantTransaction(app(), TENANT_A, (client) =>
      work(postgresMembershipWriter(client, TENANT_A)),
    );

  beforeEach(async () => {
    await inTenant(async (writer) => {
      for (const subject of [BOB, CAROL]) await writer.recordMembership(subject, 1, true);
    });
    await addRole(TENANT_A, MANAGERS);
    await addRole(TENANT_A, VIEWERS);
    await addAssignment(TENANT_A, { ...BOBS, subject: BOB });
    await clearOutbox();
  });

  /**
   * Starts `attempt` while `hold`'s transaction is open, commits that one once the attempt waits for
   * it, and resolves with how the attempt ended.
   */
  async function against(
    hold: (beforeCommit: () => Promise<void>) => Promise<void>,
    attempt: () => Promise<unknown>,
  ): Promise<string> {
    const made = Promise.withResolvers<undefined>();
    const commit = Promise.withResolvers<undefined>();
    const other = hold(async () => {
      made.resolve(undefined);
      await commit.promise;
    });
    await Promise.race([made.promise, other]);
    const outcome = attempt().then(
      () => 'done',
      (error: unknown) => (error instanceof Error ? error.name : 'error'),
    );
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await migrator().query(
            "SELECT 1 FROM pg_locks WHERE NOT granted AND locktype = 'advisory'",
          );
          expect(rows).toHaveLength(1);
        },
        { timeout: 4_000, interval: 20 },
      );
    } finally {
      commit.resolve(undefined);
      await other;
    }
    return outcome;
  }

  const change =
    (work: (changes: AccessChanges) => Promise<unknown>) => (commit: () => Promise<void>) =>
      store().exclusively(TENANT_A, async (changes) => {
        await work(changes);
        await commit();
      });

  it('goes through while nothing changes', async () => {
    await access().createAssignment(BOB, TENANT_A, toCarol, 'req');
    await expect(store().listAssignments(TENANT_A, { subject: CAROL })).resolves.toHaveLength(1);
  });

  it('has no right without a membership, whatever is assigned, until the person joins', async () => {
    const auditors = role(52, 'auditors', ['audit.records.read']);
    await addRole(TENANT_A, auditors);
    const given = assignment(52, {
      role: { kind: 'tenant', roleId: auditors.id },
      scope: { kind: 'tenant' },
    });
    await addAssignment(TENANT_A, given);
    await expect(access().permissionsOf(ALICE, TENANT_A)).resolves.toEqual([]);
    await inTenant(async (writer) => {
      await writer.recordMembership(ALICE, 1, true);
    });
    await expect(access().permissionsOf(ALICE, TENANT_A)).resolves.toContain('audit.records.read');
  });

  it('gives up after five seconds behind another change, and has changed nothing', async () => {
    const input = { names: named('late'), permissions: ['access.roles.read'] };
    await store().exclusively(TENANT_A, async () => {
      await expect(access().createRole(BOB, TENANT_A, input, 'req')).rejects.toMatchObject({
        code: '55P03',
      });
    });
    expect((await store().listRoles(TENANT_A)).map(({ key }) => key)).not.toContain('late');
    expect(await outbox()).toEqual([]);
  });

  it('is refused once the caller’s role is taken away', async () => {
    const input = { names: named('late'), permissions: ['access.roles.read'] };
    expect(
      await against(
        change((changes) => changes.removeAssignment(TENANT_A, BOBS.id, [])),
        () => access().createRole(BOB, TENANT_A, input, 'req'),
      ),
    ).toBe('AccessDeniedError');
    expect((await store().listRoles(TENANT_A)).map(({ key }) => key)).not.toContain('late');
    expect(await outbox()).toEqual([]);
  });

  it('is refused once the caller’s role no longer allows it', async () => {
    const narrowed = { ...MANAGERS, permissions: ['access.roles.manage', 'access.roles.read'] };
    expect(
      await against(
        change((changes) => changes.updateRole(TENANT_A, MANAGERS, narrowed, [])),
        () => access().createAssignment(BOB, TENANT_A, toCarol, 'req'),
      ),
    ).toBe('AccessDeniedError');
    await expect(store().listAssignments(TENANT_A, { subject: CAROL })).resolves.toEqual([]);
  });

  it('is refused once the role to give allows more than the caller may', async () => {
    const wider = { ...VIEWERS, permissions: ['access.roles.read', 'audit.records.read'] };
    expect(
      await against(
        change((changes) => changes.updateRole(TENANT_A, VIEWERS, wider, [])),
        () => access().createAssignment(BOB, TENANT_A, toCarol, 'req'),
      ),
    ).toBe('AccessDeniedError');
    await expect(store().listAssignments(TENANT_A, { subject: CAROL })).resolves.toEqual([]);
  });

  it('is refused once the caller is no member any more', async () => {
    const memberships = membershipUseCases({
      catalog: contractsCatalog,
      clock: () => NOW,
      newId: () => '0f000000-0000-4000-8000-0000000000f3',
    });
    const event = { id: '0f000000-0000-4000-8000-0000000000e3', correlationId: 'req' };
    expect(
      await against(
        (commit) =>
          inTenant(async (writer) => {
            await memberships.memberRemoved(writer, { subject: BOB, version: 2 }, event);
            await commit();
          }),
        () => access().createAssignment(BOB, TENANT_A, toCarol, 'req'),
      ),
    ).toBe('AccessDeniedError');
    await expect(store().listAssignments(TENANT_A, { subject: CAROL })).resolves.toEqual([]);
  });

  it('is refused at once to who may not make it, however long the tenant is locked', async () => {
    const input = { names: named('late'), permissions: ['access.roles.read'] };
    await store().exclusively(TENANT_A, async () => {
      // Waiting for the lock would end in its timeout instead.
      await expect(access().createRole(CAROL, TENANT_A, input, 'req')).rejects.toThrow(
        AccessDeniedError,
      );
    });
  });

  it('ends a transaction that holds the lock and hangs', async () => {
    await withTenantTransaction(app(), TENANT_A, async (client) => {
      await lockTenant(client, TENANT_A);
      const { rows } = await client.query('SHOW idle_in_transaction_session_timeout');
      expect(rows).toEqual([{ idle_in_transaction_session_timeout: '10s' }]);
    });
  });

  it('undoes everything when the work fails', async () => {
    await expect(
      store().exclusively(TENANT_A, async (changes) => {
        await changes.removeAssignment(TENANT_A, BOBS.id, [assignmentsChanged(BOB, 'req', NOW)]);
        throw new Error('fictional');
      }),
    ).rejects.toThrow('fictional');
    await expect(store().findAssignment(TENANT_A, BOBS.id)).resolves.toBeDefined();
    expect(await outbox()).toEqual([]);
  });

  it('is one lock per tenant, whatever the case of its id, and none for another', async () => {
    const add = (tenantId: string) => () =>
      store().exclusively(tenantId, (changes) => changes.findRole(tenantId, VIEWERS.id));
    expect(
      await against(
        change(() => Promise.resolve()),
        add(TENANT_A.toUpperCase()),
      ),
    ).toBe('done');
    await store().exclusively(TENANT_A, async () => {
      await add(TENANT_B)();
    });
  });
});
