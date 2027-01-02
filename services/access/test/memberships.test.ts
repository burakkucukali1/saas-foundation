import { describe, expect, it } from 'vitest';
import {
  ASSIGNMENTS_CHANGED,
  MEMBERSHIP_APPLIED,
  type OutgoingEvent,
} from '../src/application/events.ts';
import { membershipUseCases, type MembershipWriter } from '../src/application/memberships.ts';
import type { Assignment, RoleRef } from '../src/domain/access.ts';
import { ASSIGNMENTS_MANAGE, READ, testCatalog, WRITE } from './support/fixtures.ts';

// Fictional subjects and ids.
const NOW = new Date('2026-12-16T10:00:00.000Z');
const REQUEST = '7c7c7c7c-0000-4000-8000-00000000007c';
const EVENT = { id: REQUEST, correlationId: 'provision-acme' };

function fakeWriter(
  existing: Assignment[] = [],
  roles: Readonly<Record<string, readonly string[]>> = {},
) {
  const assignments = [...existing];
  const published: OutgoingEvent[] = [];
  const versions = new Map<string, number>();
  // Who holds a role is a member, unless the test says otherwise.
  const known = new Map(existing.map((each) => [each.subject, { version: 0, member: true }]));
  const changes: string[] = [];
  let locked = false;
  const writer: MembershipWriter = {
    lockTenant() {
      locked = true;
      return Promise.resolve();
    },
    // The first step of every use case: it must have the tenant's lock.
    recordMembership(subject, version, member) {
      if (!locked) return Promise.reject(new Error('The tenant is not locked.'));
      if ((known.get(subject)?.version ?? 0) >= version) return Promise.resolve(false);
      known.set(subject, { version, member });
      return Promise.resolve(true);
    },
    advanceMembership(subject, version, change) {
      const last = versions.get(subject) ?? 0;
      changes.push(change);
      if (last >= version) return Promise.resolve(false);
      versions.set(subject, version);
      return Promise.resolve(true);
    },
    grantsOf(subject) {
      return Promise.resolve({
        member: known.get(subject)?.member ?? false,
        assignments: assignments
          .filter((each) => each.subject === subject)
          .map(({ role, scope }) => ({
            role,
            permissions: role.kind === 'tenant' ? roles[role.roleId] : undefined,
            scope,
          })),
      });
    },
    rolePermissions(roleId) {
      return Promise.resolve(roles[roleId]);
    },
    addAssignmentIfMissing(assignment) {
      const same = assignments.some(
        (a) =>
          a.subject === assignment.subject &&
          JSON.stringify(a.role) === JSON.stringify(assignment.role) &&
          JSON.stringify(a.scope) === JSON.stringify(assignment.scope),
      );
      if (!same) assignments.push(assignment);
      return Promise.resolve(!same);
    },
    removeSubject(subject) {
      const before = assignments.length;
      for (let i = assignments.length - 1; i >= 0; i -= 1) {
        if (assignments[i]?.subject === subject) assignments.splice(i, 1);
      }
      return Promise.resolve(before - assignments.length);
    },
    publish(event) {
      published.push(event);
      return Promise.resolve();
    },
  };
  const isMember = (subject: string) => known.get(subject)?.member ?? false;
  return { writer, assignments, published, changes, isMember };
}

const memberships = membershipUseCases({
  catalog: testCatalog,
  clock: () => NOW,
  newId: () => 'a-new-id',
});

describe('memberAdded', () => {
  it('gives the named system role tenant-wide and answers with the request id', async () => {
    const { writer, assignments, published } = fakeWriter();
    await memberships.memberAdded(
      writer,
      { subject: 'user-ada', version: 1, systemRole: 'owner' },
      EVENT,
    );
    expect(assignments).toEqual([
      {
        id: 'a-new-id',
        subject: 'user-ada',
        role: { kind: 'system', key: 'owner' },
        scope: { kind: 'tenant' },
        createdAt: NOW,
      },
    ]);
    expect(published.map((event) => event.type)).toEqual([ASSIGNMENTS_CHANGED, MEMBERSHIP_APPLIED]);
    expect(published[1]?.payload).toEqual({ subject: 'user-ada', requestId: REQUEST });
    expect(published.every((event) => event.correlationId === 'provision-acme')).toBe(true);
  });

  it('answers a newer request without a second assignment when the role is there', async () => {
    const { writer, assignments, published } = fakeWriter();
    await memberships.memberAdded(
      writer,
      { subject: 'user-ada', version: 1, systemRole: 'owner' },
      EVENT,
    );
    published.length = 0;
    await memberships.memberAdded(
      writer,
      { subject: 'user-ada', version: 2, systemRole: 'owner' },
      EVENT,
    );
    expect(assignments).toHaveLength(1);
    expect(published.map((event) => event.type)).toEqual([ASSIGNMENTS_CHANGED, MEMBERSHIP_APPLIED]);
  });

  it('ignores an addition older than a removal it arrives after, and does not answer it', async () => {
    const { writer, assignments, published, isMember } = fakeWriter();
    await memberships.memberRemoved(writer, { subject: 'user-ada', version: 2 }, EVENT);
    await memberships.memberAdded(
      writer,
      { subject: 'user-ada', version: 1, systemRole: 'owner' },
      EVENT,
    );
    expect(assignments).toEqual([]);
    // Only the removal: it says that what the subject may do changed.
    expect(published.map((event) => event.type)).toEqual([ASSIGNMENTS_CHANGED]);
    expect(isMember('user-ada')).toBe(false);
  });

  it('gives no role to a member without a system role, but keeps the membership and answers', async () => {
    const { writer, assignments, published, isMember } = fakeWriter();
    await memberships.memberAdded(writer, { subject: 'user-bo', version: 1 }, EVENT);
    expect(assignments).toEqual([]);
    expect(isMember('user-bo')).toBe(true);
    expect(published.map((event) => event.type)).toEqual([ASSIGNMENTS_CHANGED, MEMBERSHIP_APPLIED]);
  });
});

describe('memberAdded with the role of an invitation', () => {
  const OWNER_ROLE: RoleRef = { kind: 'system', key: 'owner' };
  const role = (roleId: string): RoleRef => ({ kind: 'tenant', roleId });
  const ROLES = {
    reader: [READ],
    writer: [READ, WRITE],
    manager: [READ, ASSIGNMENTS_MANAGE],
  };
  const held = (subject: string, ref: RoleRef): Assignment => ({
    id: `held-${subject}`,
    subject,
    role: ref,
    scope: { kind: 'tenant' },
    createdAt: NOW,
  });
  const join = async (existing: Assignment[], offered: RoleRef) => {
    const { writer, assignments, published } = fakeWriter(existing, ROLES);
    await memberships.memberAdded(
      writer,
      { subject: 'user-bo', version: 1, grant: { role: offered, grantedBy: 'user-ada' } },
      EVENT,
    );
    return {
      given: assignments.filter((each) => each.subject === 'user-bo').map((each) => each.role),
      types: published.map((event) => event.type),
    };
  };

  it('does not give it when who offered it is no member any more, whatever they still hold', async () => {
    const owner = held('user-ada', OWNER_ROLE);
    const { writer, assignments } = fakeWriter([owner], ROLES);
    await writer.lockTenant();
    await writer.recordMembership('user-ada', 1, false);
    await memberships.memberAdded(
      writer,
      {
        subject: 'user-bo',
        version: 1,
        grant: { role: role('reader'), grantedBy: 'user-ada' },
      },
      EVENT,
    );
    expect(assignments).toEqual([owner]);
  });

  it('gives it tenant-wide when the member who offered it may give it', async () => {
    const { given, types } = await join([held('user-ada', OWNER_ROLE)], role('writer'));
    expect(given).toEqual([role('writer')]);
    expect(types).toEqual([ASSIGNMENTS_CHANGED, MEMBERSHIP_APPLIED]);
    const manager = await join([held('user-ada', role('manager'))], role('reader'));
    expect(manager.given).toEqual([role('reader')]);
  });

  it.each([
    ['was removed or lost every role since', [], role('reader')],
    ['may no longer manage assignments', [held('user-ada', role('writer'))], role('reader')],
    ['holds less than the role grants', [held('user-ada', role('manager'))], role('writer')],
    ['is no owner, for the owner role', [held('user-ada', role('manager'))], OWNER_ROLE],
    ['is the owner, for the owner role', [held('user-ada', OWNER_ROLE)], OWNER_ROLE],
    [
      'manages one resource only',
      [
        {
          ...held('user-ada', OWNER_ROLE),
          scope: { kind: 'resource', type: 'demo.item', id: 'one' },
        } satisfies Assignment,
      ],
      role('reader'),
    ],
  ])('lets the member join without it when whoever offered it %s', async (_why, existing, ref) => {
    const { given, types } = await join(existing, ref);
    expect(given).toEqual([]);
    expect(types).toEqual([ASSIGNMENTS_CHANGED, MEMBERSHIP_APPLIED]);
  });

  it('lets the member join without a role that is gone', async () => {
    const owner = [held('user-ada', OWNER_ROLE)];
    expect((await join(owner, role('deleted'))).given).toEqual([]);
    expect((await join(owner, { kind: 'system', key: 'dropped' })).given).toEqual([]);
  });
});

describe('memberRemoved', () => {
  it('takes away every assignment of the subject, the owner role too, and reports it', async () => {
    const owner: Assignment = {
      id: 'a1',
      subject: 'user-ada',
      role: { kind: 'system', key: 'owner' },
      scope: { kind: 'tenant' },
      createdAt: NOW,
    };
    const other: Assignment = { ...owner, id: 'a2', subject: 'user-bo' };
    const { writer, assignments, published } = fakeWriter([owner, other]);
    await memberships.memberRemoved(writer, { subject: 'user-ada', version: 1 }, EVENT);
    expect(assignments).toEqual([other]);
    expect(published).toEqual([
      {
        type: ASSIGNMENTS_CHANGED,
        payload: { subject: 'user-ada' },
        correlationId: 'provision-acme',
        occurredAt: NOW,
      },
    ]);
  });

  it('ends the membership of a subject without a role, and reports it', async () => {
    const { writer, published, isMember } = fakeWriter();
    await memberships.memberAdded(writer, { subject: 'user-bo', version: 1 }, EVENT);
    published.length = 0;
    await memberships.memberRemoved(writer, { subject: 'user-bo', version: 2 }, EVENT);
    expect(isMember('user-bo')).toBe(false);
    expect(published.map((event) => event.type)).toEqual([ASSIGNMENTS_CHANGED]);
  });

  it('ends the membership also when a later removal is reserved already', async () => {
    const { writer, isMember } = fakeWriter();
    await memberships.memberAdded(writer, { subject: 'user-bo', version: 1 }, EVENT);
    // Two removals at once: the one at version 3 is only reserved, the one at 2 happened.
    await writer.advanceMembership('user-bo', 3, 'removed');
    await memberships.memberRemoved(writer, { subject: 'user-bo', version: 2 }, EVENT);
    expect(isMember('user-bo')).toBe(false);
  });

  it('ignores a removal older than an addition it arrives after, so the role stays', async () => {
    const { writer, assignments } = fakeWriter();
    await memberships.memberAdded(
      writer,
      { subject: 'user-ada', version: 3, systemRole: 'owner' },
      EVENT,
    );
    await memberships.memberRemoved(writer, { subject: 'user-ada', version: 2 }, EVENT);
    expect(assignments).toHaveLength(1);
  });

  it('tells the writer which change it applies, so a reserved removal can end', async () => {
    const { writer, changes } = fakeWriter();
    await memberships.memberAdded(writer, { subject: 'user-ada', version: 1 }, EVENT);
    await memberships.memberRemoved(writer, { subject: 'user-ada', version: 2 }, EVENT);
    expect(changes).toEqual(['added', 'removed']);
  });
});

describe('memberConfirmed (docs/adr/0057)', () => {
  it('keeps a member of before, changes no role and announces nothing', async () => {
    const { writer, assignments, published, isMember, changes } = fakeWriter();
    await memberships.memberConfirmed(writer, { subject: 'user-bo', version: 5 });
    expect(isMember('user-bo')).toBe(true);
    expect(assignments).toEqual([]);
    expect(changes).toEqual([]);
    expect(published).toEqual([]);
  });

  it('does not bring back a member who left since, nor hide an earlier addition that arrives late', async () => {
    const { writer, assignments, isMember } = fakeWriter();
    await memberships.memberRemoved(writer, { subject: 'user-bo', version: 6 }, EVENT);
    await memberships.memberConfirmed(writer, { subject: 'user-bo', version: 5 });
    expect(isMember('user-bo')).toBe(false);
    await memberships.memberConfirmed(writer, { subject: 'user-ada', version: 5 });
    await memberships.memberAdded(
      writer,
      { subject: 'user-ada', version: 4, systemRole: 'owner' },
      EVENT,
    );
    expect(assignments.map((each) => each.subject)).toEqual(['user-ada']);
  });
});
