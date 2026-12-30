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
  const changes: string[] = [];
  const writer: MembershipWriter = {
    advanceMembership(subject, version, change) {
      const last = versions.get(subject) ?? 0;
      changes.push(change);
      if (last >= version) return Promise.resolve(false);
      versions.set(subject, version);
      return Promise.resolve(true);
    },
    grantsOf(subject) {
      return Promise.resolve(
        assignments
          .filter((each) => each.subject === subject)
          .map(({ role, scope }) => ({
            role,
            permissions: role.kind === 'tenant' ? roles[role.roleId] : undefined,
            scope,
          })),
      );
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
  return { writer, assignments, published, changes };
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

  it('answers a newer request without a second assignment or a change event when the role is there', async () => {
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
    expect(published.map((event) => event.type)).toEqual([MEMBERSHIP_APPLIED]);
  });

  it('ignores an addition older than a removal it arrives after, and does not answer it', async () => {
    const { writer, assignments, published } = fakeWriter();
    await memberships.memberRemoved(writer, { subject: 'user-ada', version: 2 }, EVENT);
    await memberships.memberAdded(
      writer,
      { subject: 'user-ada', version: 1, systemRole: 'owner' },
      EVENT,
    );
    expect(assignments).toEqual([]);
    expect(published).toEqual([]);
  });

  it('gives nothing to a member without a system role, but still answers', async () => {
    const { writer, assignments, published } = fakeWriter();
    await memberships.memberAdded(writer, { subject: 'user-bo', version: 1 }, EVENT);
    expect(assignments).toEqual([]);
    expect(published.map((event) => event.type)).toEqual([MEMBERSHIP_APPLIED]);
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
    expect(types).toEqual([MEMBERSHIP_APPLIED]);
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

  it('reports nothing when the subject had nothing', async () => {
    const { writer, published } = fakeWriter();
    await memberships.memberRemoved(writer, { subject: 'user-ada', version: 1 }, EVENT);
    expect(published).toEqual([]);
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
