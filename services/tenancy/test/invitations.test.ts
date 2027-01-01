import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  InvitationBudgetError,
  InvitationForAnotherAddressError,
  InvitationInvalidError,
  InvitationNotFoundError,
  invitationUseCases,
  InvitedAlreadyError,
} from '../src/application/invitations.ts';
import {
  MemberLimitError,
  MembersForbiddenError,
  MembersUnavailableError,
  RoleNotAllowedError,
  RoleNotFoundError,
} from '../src/application/members.ts';
import { TenantAccessDeniedError } from '../src/application/tenants.ts';
import {
  INVITATION_BUDGET_WINDOW_MS,
  INVITATION_LIFETIME_MS,
  INVITATION_LOCALES,
  INVITATIONS_PER_DAY,
} from '../src/domain/invitation.ts';
import {
  countingSecrets,
  fakeMemberChecks,
  inMemoryInvitationStore,
  inMemoryMemberStore,
  recordingMailer,
} from './support/fake-members.ts';
import { ALICE, ATLAS, BOB, BOREAS, NOBODY } from './support/fixtures.ts';

// The invitation use cases (docs/adr/0035) with the in-memory stores and fake answers of the other
// services. The inviter's permission is checked before them (test/http.test.ts).

const NOW = new Date('2026-12-28T10:00:00.000Z');
const TOKEN = 'token-of-alice';
const BOBS_ADDRESS = 'bob@example.test';
const ACCEPT_PAGE = 'http://localhost:3000/invitations/accept';

function setUp(
  answers: Parameters<typeof fakeMemberChecks>[0] = { limit: 3 },
  tenants: Parameters<typeof inMemoryInvitationStore>[1] = [ATLAS, BOREAS],
) {
  let now = NOW;
  const members = inMemoryMemberStore([{ tenantId: ATLAS.id, subject: ALICE, since: NOW }]);
  const store = inMemoryInvitationStore(members, tenants);
  const checks = fakeMemberChecks(answers);
  const mailer = recordingMailer();
  const invitations = invitationUseCases({
    store,
    checks,
    secrets: countingSecrets(),
    mailer,
    acceptUrl: (token) => `${ACCEPT_PAGE}?token=${encodeURIComponent(token)}`,
    clock: () => now,
  });
  /** The token of the link in the n-th email sent. */
  const tokenOf = (index = 0) =>
    new URL(mailer.sent[index]?.email.acceptUrl ?? 'http://none').searchParams.get('token') ?? '';
  const later = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  return { members, store, checks, mailer, invitations, tokenOf, later };
}

const invite = (
  invitations: ReturnType<typeof setUp>['invitations'],
  email = BOBS_ADDRESS,
): ReturnType<ReturnType<typeof setUp>['invitations']['invite']> =>
  invitations.invite(TOKEN, ATLAS.id, ALICE, { email, locale: 'de' }, 'req-1');

describe('inviting someone', () => {
  it('stores the invitation, emails a single-use link, and asks the plan with the caller’s token', async () => {
    const { store, checks, mailer, invitations, tokenOf } = setUp();
    const invitation = await invite(invitations, ' Bob@Example.TEST ');
    expect(invitation).toMatchObject({
      email: BOBS_ADDRESS,
      invitedBy: ALICE,
      createdAt: NOW,
      expiresAt: new Date(NOW.getTime() + INVITATION_LIFETIME_MS),
    });
    expect(checks.asked).toEqual([{ token: TOKEN, what: `limit ${ATLAS.id}` }]);
    expect(mailer.sent).toEqual([
      {
        tenantId: ATLAS.id,
        email: {
          to: BOBS_ADDRESS,
          locale: 'de',
          tenantName: ATLAS.name,
          acceptUrl: expect.stringMatching(
            /^http:\/\/localhost:3000\/invitations\/accept\?token=/,
          ) as unknown,
          expiresAt: invitation.expiresAt,
        },
      },
    ]);
    // The token names the tenant and the secret; only the secret's hash is stored.
    expect(tokenOf()).toMatch(new RegExp(`^${ATLAS.id}\\.[A-Za-z0-9_-]{43}$`));
    expect(JSON.stringify(store.invitations)).not.toContain(tokenOf().split('.')[1]);
    expect(store.events).toEqual([
      { type: 'invitation.created', tenantId: ATLAS.id, invitationId: invitation.id, by: ALICE },
    ]);
    await expect(invitations.list(ATLAS.id)).resolves.toEqual([invitation]);
  });

  it('counts the open invitations toward the plan’s member limit', async () => {
    // Alice is the only member; two seats are left.
    const { invitations } = setUp({ limit: 3 });
    await invite(invitations, 'one@example.test');
    await invite(invitations, 'two@example.test');
    await expect(invite(invitations, 'three@example.test')).rejects.toThrow(MemberLimitError);
    const unlimited = setUp({ limit: null });
    for (const email of ['one@example.test', 'two@example.test', 'three@example.test']) {
      await invite(unlimited.invitations, email);
    }
    await expect(unlimited.invitations.list(ATLAS.id)).resolves.toHaveLength(3);
  });

  it('frees the seats of withdrawn and expired invitations', async () => {
    const { invitations, later } = setUp({ limit: 2 });
    const first = await invite(invitations, 'one@example.test');
    await expect(invite(invitations, 'two@example.test')).rejects.toThrow(MemberLimitError);
    await invitations.revoke(ATLAS.id, first.id, ALICE, 'r');
    await invite(invitations, 'two@example.test');
    later(INVITATION_LIFETIME_MS);
    await expect(invitations.list(ATLAS.id)).resolves.toEqual([]);
    await expect(invite(invitations, 'three@example.test')).resolves.toBeDefined();
  });

  it('sends an invitation again: a new link and lifetime, the same address and role, in the same seat', async () => {
    const { store, checks, mailer, invitations, tokenOf, later } = setUp({ limit: 2 });
    const role = { kind: 'tenant', roleId: '0c000000-0000-4000-8000-000000000001' } as const;
    const first = await invitations.invite(
      TOKEN,
      ATLAS.id,
      ALICE,
      { email: BOBS_ADDRESS, locale: 'de', role },
      'req-1',
    );
    later(60_000);
    checks.asked.length = 0;
    const again = await invitations.resend(TOKEN, ATLAS.id, first.id, NOBODY, 'tr', 'req-2');
    expect(again).toMatchObject({ email: BOBS_ADDRESS, role, invitedBy: NOBODY });
    expect(again.expiresAt.getTime()).toBe(first.expiresAt.getTime() + 60_000);
    // The one who sends it again is asked about, as for a new invitation.
    expect(checks.asked.map((each) => each.what)).toEqual([
      `limit ${ATLAS.id}`,
      `role ${ATLAS.id} ${JSON.stringify(role)}`,
    ]);
    expect(mailer.sent[1]?.email).toMatchObject({ to: BOBS_ADDRESS, locale: 'tr' });
    expect(tokenOf(1)).not.toBe(tokenOf(0));
    await expect(invitations.list(ATLAS.id)).resolves.toEqual([again]);
    expect(store.events.map((event) => event.type)).toEqual([
      'invitation.created',
      'invitation.revoked',
      'invitation.created',
    ]);
  });

  it('does not send again what is not open, or offers a role the sender may not give', async () => {
    const { invitations } = setUp({ limit: 3 });
    const made = await invite(invitations);
    await invitations.revoke(ATLAS.id, made.id, ALICE, 'r');
    await expect(invitations.resend(TOKEN, ATLAS.id, made.id, ALICE, 'en', 'r')).rejects.toThrow(
      InvitationNotFoundError,
    );
    const open = await invite(invitations);
    await expect(invitations.resend(TOKEN, BOREAS.id, open.id, ALICE, 'en', 'r')).rejects.toThrow(
      InvitationNotFoundError,
    );
    const answers: Parameters<typeof fakeMemberChecks>[0] = { limit: 3 };
    const refusing = setUp(answers);
    const offered = await refusing.invitations.invite(
      TOKEN,
      ATLAS.id,
      ALICE,
      { email: BOBS_ADDRESS, locale: 'en', role: { kind: 'system', key: 'owner' } },
      'r',
    );
    answers.role = new RoleNotAllowedError();
    await expect(
      refusing.invitations.resend(TOKEN, ATLAS.id, offered.id, ALICE, 'en', 'r'),
    ).rejects.toThrow(RoleNotAllowedError);
    await expect(refusing.invitations.list(ATLAS.id)).resolves.toEqual([offered]);
  });

  it('counts each time toward the day’s invitations, and keeps the open one when they are used up', async () => {
    const { invitations } = setUp({ limit: 3 });
    let open = await invite(invitations);
    for (let each = 1; each < INVITATIONS_PER_DAY; each += 1) {
      open = await invitations.resend(TOKEN, ATLAS.id, open.id, ALICE, 'en', 'r');
    }
    await expect(invitations.resend(TOKEN, ATLAS.id, open.id, ALICE, 'en', 'r')).rejects.toThrow(
      InvitationBudgetError,
    );
    await expect(invitations.list(ATLAS.id)).resolves.toEqual([open]);
  });

  it('stops a tenant that withdraws and invites again after a day’s invitations', async () => {
    const { mailer, invitations, later } = setUp({ limit: 2 });
    for (let each = 0; each < INVITATIONS_PER_DAY; each += 1) {
      const made = await invite(invitations, `guest-${String(each)}@example.test`);
      await invitations.revoke(ATLAS.id, made.id, ALICE, 'r');
    }
    await expect(invite(invitations, 'one-more@example.test')).rejects.toThrow(
      InvitationBudgetError,
    );
    expect(mailer.sent).toHaveLength(INVITATIONS_PER_DAY);
    later(INVITATION_BUDGET_WINDOW_MS);
    await expect(invite(invitations, 'one-more@example.test')).resolves.toBeDefined();
  });

  it('refuses a second open invitation of the same address', async () => {
    const { mailer, invitations } = setUp();
    await invite(invitations);
    await expect(invite(invitations, 'BOB@example.test')).rejects.toThrow(InvitedAlreadyError);
    expect(mailer.sent).toHaveLength(1);
  });

  it('refuses a tenant that is not active, as one the caller cannot see', async () => {
    const { members, mailer, invitations } = setUp();
    members.inactive.add(ATLAS.id);
    await expect(invite(invitations)).rejects.toThrow(TenantAccessDeniedError);
    expect(mailer.sent).toEqual([]);
  });

  it('invites nobody when the plan cannot be read, or the caller may not read it', async () => {
    for (const limit of [new MembersUnavailableError('down'), new MembersForbiddenError('plan')]) {
      const { store, mailer, invitations } = setUp({ limit });
      await expect(invite(invitations)).rejects.toBe(limit);
      expect(store.invitations).toEqual([]);
      expect(mailer.sent).toEqual([]);
    }
  });

  it('withdraws the invitation when its email is not sent, so it holds no seat', async () => {
    const { store, mailer, invitations } = setUp({ limit: 2 });
    mailer.fail = true;
    await expect(invite(invitations)).rejects.toThrow(MembersUnavailableError);
    await expect(invitations.list(ATLAS.id)).resolves.toEqual([]);
    expect(store.events.map((event) => [event.type, event.reason])).toEqual([
      ['invitation.created', undefined],
      ['invitation.revoked', 'not-sent'],
    ]);
    mailer.fail = false;
    await expect(invite(invitations)).resolves.toBeDefined();
  });

  it('reports the email that was not sent even when withdrawing the invitation fails too', async () => {
    const { store, mailer, invitations } = setUp();
    mailer.fail = true;
    store.revoke = () => Promise.reject(new Error('database gone'));
    await expect(invite(invitations)).rejects.toThrow(MembersUnavailableError);
  });

  it('names the tenant in the email without control or invisible format characters', async () => {
    const { mailer, invitations } = setUp({ limit: 3 }, [
      { ...ATLAS, name: 'Atlas\u0007 Works\u202e' },
    ]);
    await invite(invitations);
    expect(mailer.sent[0]?.email.tenantName).toBe('Atlas  Works');
  });
});

describe('an invitation that offers a role (docs/adr/0052)', () => {
  const role = { kind: 'tenant', roleId: '0c0c0c0c-0000-4000-8000-00000000000c' } as const;
  const inviteWithRole = (invitations: ReturnType<typeof setUp>['invitations']) =>
    invitations.invite(
      TOKEN,
      ATLAS.id,
      ALICE,
      { email: BOBS_ADDRESS, locale: 'en', role },
      'req-1',
    );

  it('asks with the inviter’s token whether they may give it, and carries it to the membership', async () => {
    const { members, checks, invitations, tokenOf } = setUp();
    const invitation = await inviteWithRole(invitations);
    expect(invitation.role).toEqual(role);
    expect(checks.asked).toContainEqual({
      token: TOKEN,
      what: `role ${ATLAS.id} ${JSON.stringify(role)}`,
    });
    await expect(invitations.list(ATLAS.id)).resolves.toEqual([invitation]);
    await invitations.accept({ subject: BOB, email: BOBS_ADDRESS }, tokenOf(), 'req-2');
    expect(members.events).toEqual([
      {
        type: 'added',
        tenantId: ATLAS.id,
        subject: BOB,
        correlationId: 'req-2',
        grant: { role, grantedBy: ALICE },
      },
    ]);
  });

  it('invites nobody when the inviter may not give the role, it is gone, or nobody can say', async () => {
    for (const refusal of [
      new RoleNotAllowedError(),
      new RoleNotFoundError(),
      new MembersUnavailableError('down'),
    ]) {
      const { store, mailer, invitations } = setUp({ role: refusal });
      await expect(inviteWithRole(invitations)).rejects.toBe(refusal);
      expect(store.invitations).toEqual([]);
      expect(mailer.sent).toEqual([]);
    }
  });
});

describe('withdrawing an invitation', () => {
  it('stops its link from working', async () => {
    const { store, invitations, tokenOf } = setUp();
    const invitation = await invite(invitations);
    await invitations.revoke(ATLAS.id, invitation.id, ALICE, 'req-2');
    expect(store.events.at(-1)).toEqual({
      type: 'invitation.revoked',
      tenantId: ATLAS.id,
      invitationId: invitation.id,
      by: ALICE,
      reason: 'withdrawn',
    });
    await expect(
      invitations.accept({ subject: BOB, email: BOBS_ADDRESS }, tokenOf(), 'r'),
    ).rejects.toThrow(InvitationInvalidError);
  });

  it('answers not found for an unknown, withdrawn or accepted invitation, or another tenant’s', async () => {
    const { invitations, tokenOf } = setUp();
    const invitation = await invite(invitations);
    await expect(invitations.revoke(BOREAS.id, invitation.id, ALICE, 'r')).rejects.toThrow(
      InvitationNotFoundError,
    );
    await invitations.accept({ subject: BOB, email: BOBS_ADDRESS }, tokenOf(), 'r');
    await expect(invitations.revoke(ATLAS.id, invitation.id, ALICE, 'r')).rejects.toThrow(
      InvitationNotFoundError,
    );
  });
});

describe('accepting an invitation', () => {
  it('makes the user with the invited address a member, without a role, once', async () => {
    const { members, store, invitations, tokenOf } = setUp();
    const invitation = await invite(invitations);
    await expect(
      invitations.accept({ subject: BOB, email: 'Bob@Example.test' }, tokenOf(), 'req-3'),
    ).resolves.toEqual(ATLAS);
    expect((await members.list(ATLAS.id)).map((member) => member.subject)).toEqual([ALICE, BOB]);
    expect(members.events).toEqual([
      { type: 'added', tenantId: ATLAS.id, subject: BOB, correlationId: 'req-3' },
    ]);
    expect(store.events.at(-1)).toEqual({
      type: 'invitation.accepted',
      tenantId: ATLAS.id,
      invitationId: invitation.id,
      by: BOB,
    });
    // Single use, and no longer open.
    await expect(
      invitations.accept({ subject: BOB, email: BOBS_ADDRESS }, tokenOf(), 'r'),
    ).rejects.toThrow(InvitationInvalidError);
    await expect(invitations.list(ATLAS.id)).resolves.toEqual([]);
  });

  it('refuses a user with another address, or none verified, and leaves the invitation open', async () => {
    const { members, invitations, tokenOf } = setUp();
    await invite(invitations);
    for (const acceptor of [{ subject: NOBODY, email: 'nobody@example.test' }, { subject: BOB }]) {
      await expect(invitations.accept(acceptor, tokenOf(), 'r')).rejects.toThrow(
        InvitationForAnotherAddressError,
      );
    }
    expect(members.count(ATLAS.id)).toBe(1);
    await expect(
      invitations.accept({ subject: BOB, email: BOBS_ADDRESS }, tokenOf(), 'r'),
    ).resolves.toEqual(ATLAS);
  });

  it('refuses an expired link, a forged one and another tenant’s, all alike', async () => {
    const { invitations, tokenOf, later } = setUp();
    await invite(invitations);
    const bob = { subject: BOB, email: BOBS_ADDRESS };
    const [, secret = ''] = tokenOf().split('.');
    for (const token of [
      'not-a-token',
      `${ATLAS.id}.${'x'.repeat(43)}`,
      `${BOREAS.id}.${secret}`,
      `${ATLAS.id.toUpperCase()}.${secret}`,
    ]) {
      await expect(invitations.accept(bob, token, 'r')).rejects.toThrow(InvitationInvalidError);
    }
    later(INVITATION_LIFETIME_MS);
    await expect(invitations.accept(bob, tokenOf(), 'r')).rejects.toThrow(InvitationInvalidError);
  });

  it('uses up the invitation of someone who is a member already, adding nobody', async () => {
    const { members, invitations, tokenOf } = setUp();
    await invite(invitations, `${ALICE}@example.test`);
    await expect(
      invitations.accept({ subject: ALICE, email: `${ALICE}@example.test` }, tokenOf(), 'r'),
    ).resolves.toEqual(ATLAS);
    expect(members.events).toEqual([]);
    await expect(invitations.list(ATLAS.id)).resolves.toEqual([]);
  });

  it('does not ask the plan again: the seat was taken when the invitation was made', async () => {
    const { checks, invitations, tokenOf } = setUp({ limit: 2 });
    await invite(invitations);
    checks.asked.length = 0;
    await invitations.accept({ subject: BOB, email: BOBS_ADDRESS }, tokenOf(), 'r');
    expect(checks.asked).toEqual([]);
  });
});

describe('the languages of an invitation', () => {
  it("are the web app's (docs/adr/0056)", () => {
    // The web app's messages, one file per language. A copy that moves the web app changes this.
    const messages = path.join(import.meta.dirname, '..', '..', '..', 'apps', 'web', 'messages');
    const web = readdirSync(messages).map((name) => name.replace(/\.json$/, ''));
    expect([...INVITATION_LOCALES].sort()).toEqual(web.sort());
  });
});
