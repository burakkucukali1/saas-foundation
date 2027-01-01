import { describe, expect, it } from 'vitest';
import {
  MemberHoldsRolesError,
  MemberNotFoundError,
  MembersForbiddenError,
  MembersUnavailableError,
  memberUseCases,
} from '../src/application/members.ts';
import { fakeDirectory, fakeMemberChecks, inMemoryMemberStore } from './support/fake-members.ts';
import { ALICE, ATLAS, BOB, NOBODY } from './support/fixtures.ts';

// The member use cases (docs/adr/0024) with the in-memory store and fake answers of the other
// services. The caller's permission is checked before them (test/http.test.ts). Members join by
// invitation (test/invitations.test.ts).

const NOW = new Date('2026-12-27T10:00:00.000Z');

function setUp(answers: Parameters<typeof fakeMemberChecks>[0] = {}) {
  const store = inMemoryMemberStore([{ tenantId: ATLAS.id, subject: ALICE, since: NOW }]);
  const checks = fakeMemberChecks(answers);
  const members = memberUseCases({
    store,
    checks,
    directory: fakeDirectory({ [BOB]: { name: 'Bob Example', email: 'bob@example.test' } }),
    clock: () => NOW,
  });
  return { store, checks, members };
}

describe('listing the members', () => {
  it('names those the directory knows, and still lists the others', async () => {
    const { store, members } = setUp();
    store.join(ATLAS.id, { subject: BOB, since: NOW }, 'r');
    await expect(members.list(ATLAS.id, ALICE)).resolves.toEqual([
      { subject: ALICE, since: NOW },
      { subject: BOB, since: NOW, name: 'Bob Example', email: 'bob@example.test' },
    ]);
  });
});

describe('removing a member', () => {
  it('removes a member who holds no role, and reports it', async () => {
    const { store, checks, members } = setUp({ holdsRoles: false });
    store.join(ATLAS.id, { subject: BOB, since: NOW }, 'r');
    store.events.length = 0;
    await members.remove(ATLAS.id, BOB, ALICE, 'req-2');
    expect((await members.list(ATLAS.id, ALICE)).map((member) => member.subject)).toEqual([ALICE]);
    expect(store.events).toEqual([
      {
        type: 'removed',
        tenantId: ATLAS.id,
        subject: BOB,
        removedBy: ALICE,
        correlationId: 'req-2',
        version: 1,
      },
    ]);
    // The event carries the version the removal was reserved at, asked as the service itself.
    expect(checks.asked.at(-1)).toEqual({ what: `removal ${ATLAS.id} ${BOB} 1` });
  });

  it('refuses a member who still holds roles: they go first, under the access service’s rules', async () => {
    const { store, members } = setUp({ holdsRoles: true });
    await expect(members.remove(ATLAS.id, ALICE, ALICE, 'r')).rejects.toThrow(
      MemberHoldsRolesError,
    );
    expect(await members.list(ATLAS.id, ALICE)).toHaveLength(1);
    expect(store.events).toEqual([]);
  });

  it('answers not found for someone who is no member, and reserves nothing', async () => {
    const { checks, members } = setUp();
    await expect(members.remove(ATLAS.id, NOBODY, ALICE, 'r')).rejects.toThrow(MemberNotFoundError);
    expect(checks.asked).toEqual([]);
  });

  it('removes nobody when the roles cannot be read, or the caller may not read them', async () => {
    for (const holdsRoles of [
      new MembersUnavailableError('down'),
      new MembersForbiddenError('roles'),
    ]) {
      const { store, members } = setUp({ holdsRoles });
      await expect(members.remove(ATLAS.id, ALICE, ALICE, 'r')).rejects.toBe(holdsRoles);
      expect(store.events).toEqual([]);
    }
  });
});
