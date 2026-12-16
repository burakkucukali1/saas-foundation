import { describe, expect, it } from 'vitest';
import {
  ASSIGNMENTS_CHANGED,
  MEMBERSHIP_APPLIED,
  type OutgoingEvent,
} from '../src/application/events.ts';
import { membershipUseCases, type MembershipWriter } from '../src/application/memberships.ts';
import type { Assignment } from '../src/domain/access.ts';

// Fictional subjects and ids.
const NOW = new Date('2026-12-16T10:00:00.000Z');
const REQUEST = '7c7c7c7c-0000-4000-8000-00000000007c';
const EVENT = { id: REQUEST, correlationId: 'provision-acme' };

function fakeWriter(existing: Assignment[] = []) {
  const assignments = [...existing];
  const published: OutgoingEvent[] = [];
  const writer: MembershipWriter = {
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
  return { writer, assignments, published };
}

const memberships = membershipUseCases({ clock: () => NOW, newId: () => 'a-new-id' });

describe('memberAdded', () => {
  it('gives the named system role tenant-wide and answers with the request id', async () => {
    const { writer, assignments, published } = fakeWriter();
    await memberships.memberAdded(writer, { subject: 'user-ada', systemRole: 'owner' }, EVENT);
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

  it('answers again, without a second assignment or a change event, when the role is there', async () => {
    const { writer, assignments, published } = fakeWriter();
    await memberships.memberAdded(writer, { subject: 'user-ada', systemRole: 'owner' }, EVENT);
    published.length = 0;
    await memberships.memberAdded(writer, { subject: 'user-ada', systemRole: 'owner' }, EVENT);
    expect(assignments).toHaveLength(1);
    expect(published.map((event) => event.type)).toEqual([MEMBERSHIP_APPLIED]);
  });

  it('gives nothing to a member without a system role, but still answers', async () => {
    const { writer, assignments, published } = fakeWriter();
    await memberships.memberAdded(writer, { subject: 'user-bo' }, EVENT);
    expect(assignments).toEqual([]);
    expect(published.map((event) => event.type)).toEqual([MEMBERSHIP_APPLIED]);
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
    await memberships.memberRemoved(writer, { subject: 'user-ada' }, EVENT);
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
    await memberships.memberRemoved(writer, { subject: 'user-ada' }, EVENT);
    expect(published).toEqual([]);
  });
});
