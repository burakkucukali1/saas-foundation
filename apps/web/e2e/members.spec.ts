import AxeBuilder from '@axe-core/playwright';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { listMailpit } from '@workspace/testing';
import { z } from 'zod';
import { NORTH, sidebar, signInAs, toast, unique, WEST } from './support.ts';

// Members who are not the owner (docs/adr/0024, 0035, 0052): alice, North's owner, invites bob by email.
// The link reaches Mailpit through the tenancy and notification services; bob signs in on the way
// and accepts, and joins without a role: he reads the members and the roles, as every member may
// (docs/adr/0057). Alice gives him a role of North's own: bob can do what it allows too and nothing
// else, and an edit of the role reaches the services that cached bob's decisions
// through access.role.changed.v1 (docs/adr/0023), well before their cache would forget (30 s).

const MAILPIT = process.env['E2E_MAILPIT_URL'] ?? '';
const BOB_EMAIL = 'bob@example.test';
/** His name in Keycloak, which the members list shows (docs/adr/0052). */
const BOB = 'Bob Example';
/** North's pages (docs/adr/0058). */
const OVERVIEW = `/t/${NORTH.slug}`;
const MEMBERS = `${OVERVIEW}/settings/members`;
const ROLES = `${OVERVIEW}/settings/roles`;
const INVITATION_SUBJECT = `You are invited to ${NORTH.name}`;

const contexts: BrowserContext[] = [];

test.afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
});

async function signedIn(browser: Browser, user: 'alice' | 'bob', path: string): Promise<Page> {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();
  await signInAs(page, user, path);
  return page;
}

async function createRole(page: Page, name: string, permissions: readonly string[]): Promise<void> {
  await page.goto(ROLES);
  const form = page.getByRole('form', { name: 'New role' });
  await form.getByLabel('Name', { exact: true }).fill(name);
  for (const permission of permissions) await form.getByLabel(permission).check();
  await form.getByRole('button', { name: 'Create role' }).click();
  await expect(page.getByTestId('tenant-roles')).toContainText(name);
}

async function roleIdOf(page: Page, name: string): Promise<string> {
  const listed = (await (await page.request.get(`/api/tenants/${NORTH.slug}/roles`)).json()) as {
    items: { id: string; name: string }[];
  };
  return listed.items.find((each) => each.name === name)?.id ?? '';
}

async function memberSubjects(page: Page): Promise<string[]> {
  const listed = (await (await page.request.get(`/api/tenants/${NORTH.slug}/members`)).json()) as {
    items: { subject: string }[];
  };
  return listed.items.map((member) => member.subject);
}

async function openInvitations(page: Page): Promise<{ id: string; email: string }[]> {
  const listed = (await (
    await page.request.get(`/api/tenants/${NORTH.slug}/invitations`)
  ).json()) as { items: { id: string; email: string }[] };
  return listed.items;
}

/** Withdraws North's open invitations, as alice: a run that stopped early may have left some. */
async function withdrawAll(alice: Page, origin: string): Promise<void> {
  for (const invitation of await openInvitations(alice)) {
    await alice.request.delete(`/api/tenants/${NORTH.slug}/invitations/${invitation.id}`, {
      headers: { origin },
    });
  }
}

/** Takes the given members and roles out of North again, as alice; what is not there is skipped. */
async function cleanUp(
  alice: Page,
  origin: string,
  subjects: readonly string[],
  roleNames: readonly string[],
): Promise<void> {
  await withdrawAll(alice, origin);
  const present = await memberSubjects(alice);
  for (const subject of subjects.filter((each) => present.includes(each))) {
    await alice.request.delete(
      `/api/tenants/${NORTH.slug}/members/${encodeURIComponent(subject)}`,
      { headers: { origin } },
    );
  }
  const listed = (await (await alice.request.get(`/api/tenants/${NORTH.slug}/roles`)).json()) as {
    items: { id: string; name: string }[];
  };
  for (const role of listed.items.filter((each) => roleNames.includes(each.name))) {
    await alice.request.delete(`/api/tenants/${NORTH.slug}/roles/${role.id}`, {
      headers: { origin },
    });
  }
}

/** The members gauge on the overview: kept by the entitlement service from tenancy's events. */
async function membersUsed(page: Page): Promise<number> {
  await page.goto(OVERVIEW);
  const text = (await page.getByTestId('tenant-usage-members').textContent()) ?? '';
  const used = /^(\d+) /.exec(text)?.[1];
  if (used === undefined) throw new Error(`no member count in "${text}"`);
  return Number(used);
}

const mailText = z.object({ Text: z.string() });

/**
 * The path of the link in the newest invitation email to bob that is not among `seen`: it comes
 * through the tenancy and notification services before the invitation is answered.
 */
async function invitationLink(seen: readonly string[]): Promise<string> {
  expect(MAILPIT, 'E2E_MAILPIT_URL (run with pnpm web:e2e)').not.toBe('');
  const id = (await listMailpit(MAILPIT))
    .filter((mail) => mail.subject === INVITATION_SUBJECT && mail.to.includes(BOB_EMAIL))
    .map((mail) => mail.id)
    .findLast((each) => !seen.includes(each));
  if (id === undefined) throw new Error('no new invitation email to bob');
  const { Text } = mailText.parse(
    await (await fetch(`${MAILPIT}/api/v1/message/${encodeURIComponent(id)}`)).json(),
  );
  const link = /https?:\/\/\S+\/invitations\/accept\?token=\S+/.exec(Text)?.[0];
  if (link === undefined) throw new Error('no link in the invitation email');
  const url = new URL(link);
  return `${url.pathname}${url.search}`;
}

async function invitationMails(): Promise<string[]> {
  return (await listMailpit(MAILPIT))
    .filter((mail) => mail.subject === INVITATION_SUBJECT && mail.to.includes(BOB_EMAIL))
    .map((mail) => mail.id);
}

/** Opens the invite dialog, as a user does. */
async function openInvite(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Invite member' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite a member' });
  await expect(dialog.getByLabel('Email address')).toBeFocused();
  return dialog;
}

/**
 * Alice invites bob through the dialog, with a role of North's when one is named; the path of the
 * link that reached Mailpit.
 */
async function inviteBob(alice: Page, role?: string): Promise<string> {
  const seen = await invitationMails();
  await alice.goto(MEMBERS);
  const invite = await openInvite(alice);
  await invite.getByLabel('Email address').fill(BOB_EMAIL);
  if (role !== undefined) await invite.getByLabel('Role').selectOption({ label: role });
  await invite.getByRole('button', { name: 'Send invitation' }).click();
  await expect(toast(alice, 'success').filter({ hasText: 'Invitation sent.' })).toBeVisible();
  await expect(invite).toBeHidden();
  const pending = alice.getByTestId('tenant-invitation').filter({ hasText: BOB_EMAIL });
  await expect(pending).toContainText(role ?? 'no role');
  return invitationLink(seen);
}

/** Removes a member through their row, and the question it asks first. */
async function removeThroughRow(row: Locator): Promise<void> {
  await row.getByRole('button', { name: /^Remove member / }).click();
  const question = row.page().getByRole('alertdialog');
  await question.getByRole('button', { name: 'Remove member' }).click();
  await expect(question).toBeHidden();
}

/** Bob, signed in on the way, accepts the link and lands on North; his id, as North lists it. */
async function bobAccepts(browser: Browser, link: string): Promise<{ bob: Page; bobId: string }> {
  const bob = await signedIn(browser, 'bob', link);
  await expect(bob.getByRole('heading', { name: 'Accept the invitation' })).toBeVisible();
  await bob.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(bob).toHaveURL(new RegExp(`/t/${NORTH.slug}$`));
  // The toast of the page before outlives the navigation.
  await expect(toast(bob, 'success')).toContainText(`You joined ${NORTH.name}.`);
  await expect(bob.getByTestId('tenant-name')).toHaveText(NORTH.name);
  // So does the sidebar, without a reload (docs/adr/0051).
  await expect(sidebar(bob).getByTestId('workspace-name')).toHaveText(NORTH.name);
  await bob.goto('/account');
  const bobId = (await bob.getByTestId('user-id').textContent())?.trim() ?? '';
  expect(bobId).not.toBe('');
  return { bob, bobId };
}

test('bob, invited to North and given a role of its own, can do what the role allows and no more', async ({
  browser,
  baseURL,
}) => {
  // Three signed-in browsers, an email, and several waits for events (each well under 30 s).
  test.setTimeout(120_000);
  const origin = String(baseURL);
  const alice = await signedIn(browser, 'alice', `/t/${NORTH.slug}`);
  await expect(alice.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const readers = unique('readers');
  const notes = unique('notes');
  let bobId = '';
  try {
    await withdrawAll(alice, origin);
    await createRole(alice, readers, ['sample.notes.read']);
    await createRole(alice, notes, ['sample.notes.read']);
    // The gauge may count tenants made before the entitlement service ran: compare, do not assume.
    const usedBefore = await membersUsed(alice);

    const first = await inviteBob(alice);
    // Sent again, the invitation has a new link, and the earlier one opens nothing any more.
    const mails = await invitationMails();
    const [before] = await openInvitations(alice);
    await alice.getByRole('button', { name: `Send again: invitation to ${BOB_EMAIL}` }).click();
    await expect(
      toast(alice, 'success').filter({ hasText: 'Invitation sent again.' }),
    ).toBeVisible();
    const after = await openInvitations(alice);
    expect(after.map((each) => each.email)).toEqual([BOB_EMAIL]);
    expect(after[0]?.id).not.toBe(before?.id);
    const link = await invitationLink(mails);
    await alice.goto(first);
    await alice.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(alice.getByText('This invitation is no longer valid')).toBeVisible();
    await alice.goto(MEMBERS);
    // A second invitation to the same address is refused while the first is open.
    const invite = await openInvite(alice);
    await invite.getByLabel('Email address').fill(BOB_EMAIL);
    await invite.getByRole('button', { name: 'Send invitation' }).click();
    // Said at the field, not in a toast: the address is what has to change.
    await expect(invite.getByRole('alert')).toContainText('open invitation already');
    await expect(invite.getByLabel('Email address')).toHaveAttribute('aria-invalid', 'true');
    await expect(toast(alice, 'error')).toHaveCount(0);
    // What was typed is still there after the dialog was closed.
    await invite.getByRole('button', { name: 'Cancel' }).click();
    await expect((await openInvite(alice)).getByLabel('Email address')).toHaveValue(BOB_EMAIL);

    // Alice is signed in with another address: the link is not hers, and stays open for bob.
    await alice.goto(link);
    // The link's token leaves this site in no Referer header.
    await expect(alice.locator('meta[name="referrer"]')).toHaveAttribute('content', 'same-origin');
    await alice.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(alice.getByText('This invitation went to another address.')).toBeVisible();

    const accepted = await bobAccepts(browser, link);
    const { bob } = accepted;
    bobId = accepted.bobId;
    // Used up: the link does nothing a second time.
    await bob.goto(link);
    await bob.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(bob.getByText('This invitation is no longer valid')).toBeVisible();

    // Bob joined without a role. He reads the members and the roles, but no invitations.
    await expect(async () => {
      await bob.goto(ROLES);
      await expect(bob.getByTestId('tenant-roles')).toContainText(readers, { timeout: 1_000 });
      await bob.goto(MEMBERS);
      await expect(bob.getByTestId('tenant-members')).toContainText(BOB_EMAIL, { timeout: 1_000 });
    }).toPass({ timeout: 10_000 });

    // Alice gives him a role of North's own.
    await alice.goto(MEMBERS);
    await expect(alice.locator('#invitations')).toContainText('No invitations sent');
    const row = alice.locator(`[data-testid="tenant-member"][data-subject="${bobId}"]`);
    // Who he is comes from Keycloak: his name and his verified address.
    await expect(row).toContainText(BOB);
    await expect(row).toContainText(BOB_EMAIL);
    await expect(row).toContainText(/Joined [A-Z][a-z]{2} \d{1,2}, \d{4}/);
    await expect(alice.getByTestId('member-count')).toHaveText(
      `${String((await memberSubjects(alice)).length)} members`,
    );
    const roleBadges = row.getByTestId('member-roles');
    await expect(roleBadges).toHaveText('no role');
    await row.getByLabel(`Role of ${BOB}`, { exact: true }).selectOption({ label: readers });
    await row.getByRole('button', { name: `Change role of ${BOB}` }).click();
    await expect(roleBadges).toHaveText(readers);
    await expect(toast(alice, 'success').filter({ hasText: 'Role changed.' })).toBeVisible();
    // The running tenancy service published tenancy.member.added.v1: the gauge counts bob.
    await expect(async () => {
      expect(await membersUsed(alice)).toBe(usedBefore + 1);
    }).toPass({ timeout: 10_000 });

    // Bob sees North, its members and its roles, but not its plan, and can change none of them.
    // What he may not do is not there, rather than disabled.
    await bob.goto(OVERVIEW);
    await expect(bob.getByTestId('tenant-name')).toHaveText(NORTH.name);
    await expect(bob.getByRole('heading', { name: 'Plan' })).toHaveCount(0);
    await bob.goto(MEMBERS);
    const main = bob.getByRole('main');
    const settings = bob.getByRole('navigation', { name: 'Settings' });
    await expect(bob.getByTestId('tenant-members')).toContainText(BOB);
    await expect(bob.locator('#invitations')).toHaveCount(0);
    await expect(main.getByRole('button')).toHaveCount(0);
    await expect(main.getByRole('combobox')).toHaveCount(0);
    await expect(settings.getByRole('link', { name: 'Activity' })).toHaveCount(0);
    await settings.getByRole('link', { name: 'Roles' }).click();
    // The reader's view of the roles: what each one allows, and nothing to change.
    await expect(
      bob.getByRole('list', { name: `What the role ${readers} allows` }).getByRole('listitem'),
    ).toHaveText(['sample.notes.read']);
    await expect(bob.getByRole('form', { name: 'New role' })).toHaveCount(0);
    await expect(main.getByRole('button')).toHaveCount(0);
    await bob.goto(`${OVERVIEW}/settings/activity`);
    await expect(bob.getByText('Your role does not allow you to see the activity')).toBeVisible();
    await expect(bob.getByTestId('tenant-activity')).toHaveCount(0);
    const json = { origin, 'content-type': 'application/json' };
    const created = await bob.request.post(`/api/tenants/${NORTH.slug}/roles`, {
      headers: json,
      data: { name: unique('bobs'), permissions: ['access.roles.read'] },
    });
    expect(created.status()).toBe(403);
    const north = `/api/tenants/${NORTH.slug}`;
    const roleId = await roleIdOf(bob, readers);
    const refused = [
      await bob.request.get(`${north}/invitations`),
      await bob.request.delete(`${north}/invitations/e0000000-0000-4000-8000-000000000001`, {
        headers: { origin },
      }),
      await bob.request.post(`${north}/invitations/e0000000-0000-4000-8000-000000000001/resend`, {
        headers: json,
        data: { locale: 'en' },
      }),
      await bob.request.put(`${north}/roles/${roleId}`, {
        headers: json,
        data: { name: readers, permissions: ['audit.records.read'] },
      }),
      await bob.request.delete(`${north}/roles/${roleId}`, { headers: { origin } }),
      await bob.request.put(`${north}/members/${bobId}`, {
        headers: json,
        data: { role: { kind: 'tenant', roleId: await roleIdOf(bob, notes) } },
      }),
      await bob.request.delete(`${north}/members/${bobId}`, { headers: { origin } }),
    ];
    expect(refused.map((response) => response.status())).toEqual(refused.map(() => 403));
    const intrusion = await bob.request.post(`/api/tenants/${NORTH.slug}/invitations`, {
      headers: json,
      data: { email: 'fictional-intruder@example.test', locale: 'en' },
    });
    expect(intrusion.status()).toBe(403);

    // Alice gives the role the plan's permission: bob sees the plan without waiting for the cache.
    await alice.goto(ROLES);
    await alice.getByRole('button', { name: `Edit role ${readers}` }).click();
    const edit = alice.getByRole('form', { name: `Edit role ${readers}` });
    await edit.getByLabel('entitlement.entitlements.read').check();
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(alice.getByText('Role saved.')).toBeVisible();
    await expect(async () => {
      await bob.goto(OVERVIEW);
      await expect(bob.getByRole('heading', { name: 'Plan' })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });

    // Another role: bob loses the plan, and still reads the roles.
    await alice.goto(MEMBERS);
    await row.getByLabel(`Role of ${BOB}`, { exact: true }).selectOption({ label: notes });
    await row.getByRole('button', { name: `Change role of ${BOB}` }).click();
    await expect(roleBadges).toHaveText(notes);
    await expect(async () => {
      await bob.goto(OVERVIEW);
      await expect(bob.getByTestId('tenant-name')).toHaveText(NORTH.name, { timeout: 1_000 });
      await expect(bob.getByRole('heading', { name: 'Plan' })).toHaveCount(0, { timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await bob.goto(ROLES);
    await expect(bob.getByTestId('tenant-roles')).toContainText(readers);

    // The last owner stays; bob can be removed, and North no longer exists for him.
    const me = alice.getByTestId('tenant-member').filter({ hasText: '(you)' });
    await removeThroughRow(me);
    await expect(toast(alice, 'error')).toHaveText(
      'The member could not be removed. A workspace must keep at least one owner.',
    );
    await removeThroughRow(row);
    await expect(row).toHaveCount(0);
    await expect(toast(alice, 'success').filter({ hasText: 'Member removed.' })).toBeVisible();
    expect((await bob.goto(`/t/${NORTH.slug}`))?.status()).toBe(404);
    await expect(async () => {
      expect(await membersUsed(alice)).toBe(usedBefore);
    }).toPass({ timeout: 10_000 });
  } finally {
    await cleanUp(alice, origin, bobId === '' ? [] : [bobId], [readers, notes]);
  }
});

test('bob, invited with a role, may manage members but not give or take more than he holds', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const origin = String(baseURL);
  const alice = await signedIn(browser, 'alice', `/t/${NORTH.slug}`);
  await expect(alice.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const managers = unique('managers');
  const auditors = unique('auditors');
  const stranger = unique('fictional-stranger');
  const json = { origin, 'content-type': 'application/json' };
  let bobId = '';
  try {
    await withdrawAll(alice, origin);
    await createRole(alice, managers, [
      'access.roles.read',
      'access.assignments.read',
      'access.assignments.manage',
      'tenancy.members.read',
      'tenancy.members.manage',
      'entitlement.entitlements.read',
    ]);
    await createRole(alice, auditors, ['audit.records.read']);
    const roleId = await roleIdOf(alice, managers);
    const accepted = await bobAccepts(browser, await inviteBob(alice, managers));
    const { bob } = accepted;
    bobId = accepted.bobId;
    // Nobody gives him a role: the access service gives the one he was invited with, once
    // tenancy.member.added.v1 reaches it (docs/adr/0052).
    await expect(async () => {
      expect((await bob.request.get(`/api/tenants/${NORTH.slug}/invitations`)).status()).toBe(200);
      await bob.goto(MEMBERS);
      await expect(bob.getByTestId('tenant-members')).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    // He manages members, not roles: each page offers what its own permission allows.
    await expect(bob.locator('#invitations')).toBeVisible();
    await expect(bob.getByRole('button', { name: /^Change role of / }).first()).toBeVisible();
    await bob.goto(ROLES);
    await expect(bob.getByTestId('tenant-roles')).toContainText(managers);
    await expect(bob.getByRole('form', { name: 'New role' })).toHaveCount(0);
    await expect(bob.getByRole('button', { name: /^(Edit|Delete) role / })).toHaveCount(0);
    await bob.goto(MEMBERS);
    // Not himself the owner, nor taking alice's owner role away.
    const promoted = await bob.request.put(`/api/tenants/${NORTH.slug}/members/${bobId}`, {
      headers: json,
      data: { role: { kind: 'system', key: 'owner' } },
    });
    expect(promoted.status()).toBe(403);
    const aliceId = (await memberSubjects(alice)).find((subject) => subject !== bobId) ?? '';
    const removed = await bob.request.delete(`/api/tenants/${NORTH.slug}/members/${aliceId}`, {
      headers: { origin },
    });
    expect(removed.status()).toBe(409);
    expect(await memberSubjects(alice)).toContain(aliceId);
    // Nobody can make another owner, alice included: not by a role, nor by an invitation.
    const owner = { kind: 'system', key: 'owner' };
    const guest = `${unique('fictional-guest')}@example.test`;
    for (const person of [alice, bob]) {
      const second = await person.request.put(`/api/tenants/${NORTH.slug}/members/${bobId}`, {
        headers: json,
        data: { role: owner },
      });
      expect(second.status()).toBe(403);
      const invited = await person.request.post(`/api/tenants/${NORTH.slug}/invitations`, {
        headers: json,
        data: { email: guest, locale: 'en', role: owner },
      });
      expect(invited.status()).toBe(403);
    }
    // Nor can he invite with a role that holds more than he does; with one he holds himself, he can.
    const dialog = await openInvite(bob);
    await expect(dialog.getByRole('option', { name: 'owner' })).toHaveCount(0);
    await dialog.getByLabel('Email address').fill(guest);
    await dialog.getByLabel('Role').selectOption({ label: auditors });
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    // Said at the field: another role is what helps.
    await expect(dialog.getByRole('alert')).toContainText('You may not give this role');
    await expect(dialog.getByLabel('Role')).toHaveAttribute('aria-invalid', 'true');
    expect(await openInvitations(alice)).toEqual([]);
    await dialog.getByLabel('Role').selectOption({ label: managers });
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Send invitation' }).click();
    await expect(dialog).toBeHidden();
    expect((await openInvitations(alice)).map((each) => each.email)).toEqual([guest]);
    // A role for someone who is not a member is refused too.
    const outsider = await bob.request.put(`/api/tenants/${NORTH.slug}/members/${stranger}`, {
      headers: json,
      data: { role: { kind: 'tenant', roleId } },
    });
    expect(outsider.status()).toBe(404);
  } finally {
    await cleanUp(alice, origin, bobId === '' ? [] : [bobId], [managers, auditors]);
  }
});

test("North's plan allows three members, open invitations hold seats, and a fourth is refused", async ({
  browser,
  baseURL,
}) => {
  // Many requests and emails, then the clean-up: more than the 30 s default.
  test.setTimeout(90_000);
  const origin = String(baseURL);
  const alice = await signedIn(browser, 'alice', `/t/${NORTH.slug}`);
  await expect(alice.getByTestId('tenant-plan')).toHaveText('Free');
  const json = { origin, 'content-type': 'application/json' };
  try {
    await withdrawAll(alice, origin);
    // Fill North's seats up to the free plan's limit of 3 with invitations to fictional addresses.
    for (let seats = (await memberSubjects(alice)).length; seats < 3; seats += 1) {
      const invited = await alice.request.post(`/api/tenants/${NORTH.slug}/invitations`, {
        headers: json,
        data: { email: `${unique('fictional-member')}@example.test`, locale: 'en' },
      });
      expect(invited.status()).toBe(204);
    }
    await alice.goto(MEMBERS);
    const invite = await openInvite(alice);
    const fourth = `${unique('fictional-member')}@example.test`;
    await invite.getByLabel('Email address').fill(fourth);
    await invite.getByRole('button', { name: 'Send invitation' }).click();
    // A limit is a warning, not an error, and names a way out.
    await expect(toast(alice, 'warning')).toContainText('plan allows no more members');
    await invite.getByRole('button', { name: 'Cancel' }).click();
    expect((await openInvitations(alice)).map((each) => each.email)).not.toContain(fourth);

    // Withdrawing one frees its seat.
    const pending = alice.getByTestId('tenant-invitation').first();
    await pending.getByRole('button', { name: /^Withdraw the invitation to / }).click();
    await expect(
      toast(alice, 'success').filter({ hasText: 'Invitation withdrawn.' }),
    ).toBeVisible();
    await expect(async () => {
      await alice.reload();
      const seats = (await memberSubjects(alice)).length + (await openInvitations(alice)).length;
      expect(seats).toBe(2);
    }).toPass({ timeout: 10_000 });
    const again = await alice.request.post(`/api/tenants/${NORTH.slug}/invitations`, {
      headers: json,
      data: { email: fourth, locale: 'en' },
    });
    expect(again.status()).toBe(204);
  } finally {
    await withdrawAll(alice, origin);
  }
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the members and the invite dialog work from the keyboard, fit a phone and pass axe, in ${colorScheme} mode`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const context = await browser.newContext({ colorScheme });
    contexts.push(context);
    const alice = await context.newPage();
    await signInAs(alice, 'alice', `/t/${NORTH.slug}`);
    await expect(alice.getByTestId('tenant-name')).toHaveText(NORTH.name);
    await withdrawAll(alice, String(baseURL));
    const helpers = unique('helpers');
    try {
      await createRole(alice, helpers, ['sample.notes.read']);
      await alice.goto(MEMBERS);
      const violations = async (): Promise<string[]> =>
        (await new AxeBuilder({ page: alice }).analyze()).violations.map(
          (violation) => `${violation.id}: ${violation.help}`,
        );
      const settled = (): Promise<void> =>
        alice.evaluate(async () => {
          await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
        });

      // Nobody is invited: the card says so, with its icon.
      const card = alice.locator('#invitations');
      await expect(card).toContainText('No invitations sent');
      await expect(card.locator('[data-slot="empty-media"] svg')).toBeVisible();
      expect(await violations()).toEqual([]);

      const open = alice.getByRole('button', { name: 'Invite member' });
      await open.focus();
      await alice.keyboard.press('Enter');
      const dialog = alice.getByRole('dialog', { name: 'Invite a member' });
      const send = dialog.getByRole('button', { name: 'Send invitation' });
      const email = dialog.getByLabel('Email address');
      await expect(send).toBeDisabled();
      await expect(email).toBeFocused();
      await alice.keyboard.type('not an address');
      await expect(email).toHaveValue('not an address');
      await expect(send).toBeDisabled();

      // Sent with Enter, once: while it is on its way the button waits, and Enter does nothing.
      const address = `${unique('fictional-member-with-quite-a-long-address')}@example.test`;
      let sent = 0;
      let letGo = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        letGo = resolve;
      });
      await alice.route('**/api/tenants/*/invitations', async (route) => {
        if (route.request().method() === 'POST') {
          sent += 1;
          await held;
        }
        await route.continue();
      });
      await dialog.getByLabel('Role').selectOption({ label: helpers });
      await email.focus();
      await alice.keyboard.press('ControlOrMeta+A');
      await alice.keyboard.type(address);
      await expect(send).toBeEnabled();
      await alice.keyboard.press('Enter');
      await expect(dialog.getByRole('button', { name: 'Sending…' })).toBeDisabled();
      await alice.keyboard.press('Enter');
      letGo();
      await expect(dialog).toBeHidden();
      expect(sent).toBe(1);
      await expect(card.getByTestId('tenant-invitation')).toContainText(address);
      await expect(card.getByTestId('tenant-invitation')).toContainText(helpers);

      // The same address again: the dialog says what is wrong at the field.
      await expect(open).toBeFocused();
      await alice.keyboard.press('Enter');
      await expect(email).toBeFocused();
      await alice.keyboard.type(address);
      await alice.keyboard.press('Enter');
      await expect(dialog.getByRole('alert')).toContainText('open invitation already');
      await settled();
      expect(await violations()).toEqual([]);

      // At the narrowest phone, with fonts as wide as Linux's: each system has its own.
      await alice.setViewportSize({ width: 320, height: 640 });
      await alice.evaluate(() => {
        for (const element of document.querySelectorAll<HTMLElement>('body, body *')) {
          const mono = getComputedStyle(element).fontFamily.includes('mono');
          element.style.fontFamily = mono ? 'Courier New, monospace' : 'Verdana, DejaVu Sans';
        }
      });
      for (const element of [dialog, alice.locator('#members'), card]) {
        const overflow = await element.evaluate((node) => node.scrollWidth - node.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
      }
      await alice.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(open).toBeFocused();
      const wider = await alice.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wider).toBeLessThanOrEqual(0);
      await settled();
      expect(await violations()).toEqual([]);

      // The question before a member goes, answered with no.
      const deletions: string[] = [];
      alice.on('request', (request) => {
        if (request.method() === 'DELETE') deletions.push(request.url());
      });
      await alice
        .getByRole('button', { name: /^Remove member / })
        .first()
        .focus();
      await alice.keyboard.press('Enter');
      const question = alice.getByRole('alertdialog');
      await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await settled();
      expect(await violations()).toEqual([]);
      await alice.keyboard.press('Escape');
      await expect(question).toBeHidden();
      await expect(alice.getByTestId('tenant-member').first()).toBeVisible();
      expect(deletions).toEqual([]);
    } finally {
      await cleanUp(alice, String(baseURL), [], [helpers]);
    }
  });
}

test('sending an invitation again waits for the answer, in the language of the page, and says a refusal', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ locale: 'de-DE' });
  contexts.push(context);
  const alice = await context.newPage();
  await signInAs(alice, 'alice', MEMBERS);
  const invitations = alice.locator('#invitations');
  await expect(invitations).toBeVisible();
  const email = `${unique('fictional-member')}@example.test`;
  try {
    await withdrawAll(alice, String(baseURL));
    const invited = await alice.request.post(`/api/tenants/${NORTH.slug}/invitations`, {
      headers: { origin: String(baseURL), 'content-type': 'application/json' },
      data: { email, locale: 'de' },
    });
    expect(invited.status()).toBe(204);
    await alice.reload();
    const row = invitations.getByTestId('tenant-invitation');
    const again = row.getByRole('button', { name: `Erneut senden: Einladung an ${email}` });
    await expect(again).toBeEnabled();

    const sent: unknown[] = [];
    let status = 403;
    let letGo = (): void => undefined;
    let held = Promise.resolve();
    const hold = (): void => {
      held = new Promise<void>((resolve) => {
        letGo = resolve;
      });
    };
    await alice.route('**/invitations/*/resend', async (route) => {
      sent.push(route.request().postDataJSON());
      await held;
      await route.fulfill({
        status,
        contentType: 'application/problem+json',
        body: JSON.stringify({ title: 'Fictional', status }),
      });
    });
    for (const [answer, text] of [
      [403, 'Sie dürfen keine Einladungen senden.'],
      [502, 'Die Einladung konnte nicht erneut gesendet werden.'],
    ] as const) {
      status = answer;
      hold();
      await again.click();
      await expect(again).toHaveText('Wird gesendet …');
      for (const button of await row.getByRole('button').all()) await expect(button).toBeDisabled();
      // After a refusal the list is read again: the invitation may be gone.
      const reread = alice.waitForResponse(
        (response) =>
          response.request().method() === 'GET' && response.url().endsWith('/invitations'),
      );
      letGo();
      await reread;
      await expect(toast(alice, 'error').filter({ hasText: text })).toBeVisible();
      await expect(again).toBeEnabled();
    }
    expect(sent).toEqual([{ locale: 'de' }, { locale: 'de' }]);
  } finally {
    await withdrawAll(alice, String(baseURL));
  }
});

test('the member and invitation routes refuse requests from other origins and malformed ones', async ({
  browser,
  baseURL,
  request,
}) => {
  const alice = await signedIn(browser, 'alice', `/t/${NORTH.slug}`);
  await expect(alice.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const members = `/api/tenants/${NORTH.slug}/members`;
  const invitations = `/api/tenants/${NORTH.slug}/invitations`;
  const data = { email: 'fictional-member@example.test', locale: 'en' };
  try {
    const foreign = await alice.request.post(invitations, {
      headers: { origin: 'http://evil.example.test', 'content-type': 'application/json' },
      data,
    });
    expect(foreign.status()).toBe(403);
    const form = await alice.request.post(invitations, {
      headers: { origin: String(baseURL), 'content-type': 'application/x-www-form-urlencoded' },
      data: 'email=fictional-member@example.test',
    });
    expect(form.status()).toBe(403);
  } finally {
    // Should a check let a request through, its invitation is withdrawn again.
    await withdrawAll(alice, String(baseURL));
  }
  for (const wrong of [
    { email: 'not an address', locale: 'en' },
    { ...data, role: 'owner' },
    { ...data, role: { kind: 'system', key: 'owner', roleId: 'x' } },
  ]) {
    const invalid = await alice.request.post(invitations, {
      headers: { origin: String(baseURL), 'content-type': 'application/json' },
      data: wrong,
    });
    expect(invalid.status()).toBe(422);
  }
  const foreignWithdraw = await alice.request.delete(
    `${invitations}/e0000000-0000-4000-8000-000000000001`,
    { headers: { origin: 'http://evil.example.test' } },
  );
  expect(foreignWithdraw.status()).toBe(403);
  const resend = (origin: string, id: string, data: object) =>
    alice.request.post(`${invitations}/${id}/resend`, {
      headers: { origin, 'content-type': 'application/json' },
      data,
    });
  const unknown = 'e0000000-0000-4000-8000-000000000001';
  for (const [response, status] of [
    [await resend('http://evil.example.test', unknown, { locale: 'en' }), 403],
    [await resend(String(baseURL), unknown, { locale: 'xx' }), 422],
    [await resend(String(baseURL), unknown, { locale: 'en', role: null }), 422],
    [await resend(String(baseURL), 'not-a-uuid', { locale: 'en' }), 404],
    [await resend(String(baseURL), unknown, { locale: 'en' }), 404],
  ] as const) {
    expect(response.status()).toBe(status);
  }
  const resendIn = (slug: string, size = 0) => ({
    url: `/api/tenants/${slug}/invitations/${unknown}/resend`,
    options: {
      headers: { origin: String(baseURL), 'content-type': 'application/json' },
      data: { locale: 'en', ...(size === 0 ? {} : { padding: 'x'.repeat(size) }) },
    },
  });
  const own = resendIn(NORTH.slug);
  expect((await request.post(own.url, own.options)).status()).toBe(401);
  const big = resendIn(NORTH.slug, 64 * 1024);
  expect((await alice.request.post(big.url, big.options)).status()).toBe(413);
  // Another's workspace answers like one that does not exist.
  const [foreignTenant, noTenant] = [resendIn(WEST.slug), resendIn('no-such-tenant')];
  const refusals = [
    await alice.request.post(foreignTenant.url, foreignTenant.options),
    await alice.request.post(noTenant.url, noTenant.options),
  ];
  expect(refusals.map((response) => response.status())).toEqual([404, 404]);
  expect(await refusals[0]?.json()).toEqual(await refusals[1]?.json());
  const foreignAccept = await alice.request.post('/api/invitations/accept', {
    headers: { origin: 'http://evil.example.test', 'content-type': 'application/json' },
    data: { token: 'fictional-token' },
  });
  expect(foreignAccept.status()).toBe(403);
  const forged = await alice.request.post('/api/invitations/accept', {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: { token: 'fictional-token' },
  });
  expect(forged.status()).toBe(404);
  for (const body of [{}, { token: '' }, { token: 'x', tenant: NORTH.slug }]) {
    const malformed = await alice.request.post('/api/invitations/accept', {
      headers: { origin: String(baseURL), 'content-type': 'application/json' },
      data: body,
    });
    expect(malformed.status()).toBe(422);
  }
  // Members join by invitation only: there is no way to add one directly.
  const added = await alice.request.post(members, {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: { subject: 'fictional-member', role: { kind: 'system', key: 'owner' } },
  });
  expect(added.status()).toBe(405);
  const foreignDelete = await alice.request.delete(`${members}/fictional-member`, {
    headers: { origin: 'http://evil.example.test' },
  });
  expect(foreignDelete.status()).toBe(403);
  const foreignChange = await alice.request.put(`${members}/fictional-member`, {
    headers: { origin: 'http://evil.example.test', 'content-type': 'application/json' },
    data: { role: { kind: 'system', key: 'owner' } },
  });
  expect(foreignChange.status()).toBe(403);
});
