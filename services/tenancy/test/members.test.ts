import { describe, expect, it } from 'vitest';
import {
  MemberExistsError,
  MemberHoldsRolesError,
  MemberLimitError,
  MemberNotFoundError,
  MembersForbiddenError,
  MembersUnavailableError,
  memberUseCases,
} from '../src/application/members.ts';
import { TenantAccessDeniedError } from '../src/application/tenants.ts';
import { fakeMemberChecks, inMemoryMemberStore } from './support/fake-members.ts';
import { ALICE, ATLAS, BOB, NOBODY } from './support/fixtures.ts';

// The member use cases (docs/adr/0024) with the in-memory store and fake answers of the other
// services. The caller's permission is checked before them (test/http.test.ts).

const NOW = new Date('2026-12-27T10:00:00.000Z');
const TOKEN = 'token-of-alice';

function setUp(answers: Parameters<typeof fakeMemberChecks>[0] = {}) {
  const store = inMemoryMemberStore([{ tenantId: ATLAS.id, subject: ALICE, since: NOW }]);
  const checks = fakeMemberChecks(answers);
  const members = memberUseCases({ store, checks, clock: () => NOW });
  return { store, checks, members };
}

describe('adding a member', () => {
  it('adds the user without a role, reports it, and asks the plan with the caller’s token', async () => {
    const { store, checks, members } = setUp({ limit: 3 });
    await expect(members.add(TOKEN, ATLAS.id, BOB, 'req-1')).resolves.toEqual({
      subject: BOB,
      since: NOW,
    });
    expect((await members.list(ATLAS.id)).map((member) => member.subject)).toEqual([ALICE, BOB]);
    expect(store.events).toEqual([
      { type: 'added', tenantId: ATLAS.id, subject: BOB, correlationId: 'req-1' },
    ]);
    expect(checks.asked).toEqual([{ token: TOKEN, what: `limit ${ATLAS.id}` }]);
  });

  it('refuses a member beyond the plan’s limit, and adds freely without one', async () => {
    const limited = setUp({ limit: 1 });
    await expect(limited.members.add(TOKEN, ATLAS.id, BOB, 'r')).rejects.toThrow(MemberLimitError);
    expect(limited.store.events).toEqual([]);
    const unlimited = setUp({ limit: null });
    await unlimited.members.add(TOKEN, ATLAS.id, BOB, 'r');
    await expect(unlimited.members.add(TOKEN, ATLAS.id, NOBODY, 'r')).resolves.toBeDefined();
  });

  it('refuses a user who is a member already', async () => {
    const { store, members } = setUp();
    await expect(members.add(TOKEN, ATLAS.id, ALICE, 'r')).rejects.toThrow(MemberExistsError);
    expect(store.events).toEqual([]);
  });

  it('refuses a tenant that is not active, as one the caller cannot see', async () => {
    const { store, members } = setUp();
    store.inactive.add(ATLAS.id);
    await expect(members.add(TOKEN, ATLAS.id, BOB, 'r')).rejects.toThrow(TenantAccessDeniedError);
  });

  it('adds nobody when the plan cannot be read, or the caller may not read it', async () => {
    for (const limit of [new MembersUnavailableError('down'), new MembersForbiddenError('plan')]) {
      const { store, members } = setUp({ limit });
      await expect(members.add(TOKEN, ATLAS.id, BOB, 'r')).rejects.toBe(limit);
      expect(store.events).toEqual([]);
    }
  });
});

describe('removing a member', () => {
  it('removes a member who holds no role, and reports it', async () => {
    const { store, checks, members } = setUp({ holdsRoles: false });
    await members.add(TOKEN, ATLAS.id, BOB, 'r');
    store.events.length = 0;
    await members.remove(TOKEN, ATLAS.id, BOB, 'req-2');
    expect((await members.list(ATLAS.id)).map((member) => member.subject)).toEqual([ALICE]);
    expect(store.events).toEqual([
      { type: 'removed', tenantId: ATLAS.id, subject: BOB, correlationId: 'req-2', version: 1 },
    ]);
    // The event carries the version the removal was reserved at.
    expect(checks.asked.at(-1)).toEqual({ token: TOKEN, what: `removal ${ATLAS.id} ${BOB} 1` });
  });

  it('refuses a member who still holds roles: they go first, under the access service’s rules', async () => {
    const { store, members } = setUp({ holdsRoles: true });
    await expect(members.remove(TOKEN, ATLAS.id, ALICE, 'r')).rejects.toThrow(
      MemberHoldsRolesError,
    );
    expect(await members.list(ATLAS.id)).toHaveLength(1);
    expect(store.events).toEqual([]);
  });

  it('answers not found for someone who is no member, and reserves nothing', async () => {
    const { checks, members } = setUp();
    await expect(members.remove(TOKEN, ATLAS.id, NOBODY, 'r')).rejects.toThrow(MemberNotFoundError);
    expect(checks.asked).toEqual([]);
  });

  it('removes nobody when the roles cannot be read, or the caller may not read them', async () => {
    for (const holdsRoles of [
      new MembersUnavailableError('down'),
      new MembersForbiddenError('roles'),
    ]) {
      const { store, members } = setUp({ holdsRoles });
      await expect(members.remove(TOKEN, ATLAS.id, ALICE, 'r')).rejects.toBe(holdsRoles);
      expect(store.events).toEqual([]);
    }
  });
});
