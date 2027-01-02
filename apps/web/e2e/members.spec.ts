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
import {
  createRole,
  named,
  NORTH,
  permissionBox,
  sidebar,
  signInAs,
  toast,
  unique,
  WEST,
} from './support.ts';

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
const MEMBERS = `${OVERVIEW}/members`;
const ROLES = `${OVERVIEW}/roles`;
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

async function makeRole(page: Page, name: string, permissions: readonly string[]): Promise<void> {
  await page.goto(ROLES);
  await createRole(page, name, permissions);
}

async function roleIdOf(page: Page, name: string): Promise<string> {
  const listed = (await (await page.request.get(`/api/tenants/${NORTH.slug}/roles`)).json()) as {
    items: { id: string; names: { en: string } }[];
  };
  return listed.items.find((each) => each.names.en === name)?.id ?? '';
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
    items: { id: string; names: { en: string } }[];
  };
  for (const role of listed.items.filter((each) => roleNames.includes(each.names.en))) {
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

/** The dialog behind the pencil in a member's row. */
async function openChangeRole(row: Locator, who: string): Promise<Locator> {
  await row.getByRole('button', { name: `Change role of ${who}` }).click();
  const dialog = row.page().getByRole('dialog', { name: `Change role of ${who}` });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Gives a member another role through their row. */
async function changeRole(row: Locator, who: string, role: string): Promise<void> {
  const dialog = await openChangeRole(row, who);
  await dialog.getByLabel('Role').selectOption({ label: role });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
}

/** A refused change says why, and keeps the dialog and the choice; nothing changes. */
async function refuseChange(page: Page, row: Locator, role: string): Promise<void> {
  let status = 403;
  const member = '**/api/tenants/*/members/*';
  await page.route(member, (route) =>
    route.fulfill({
      status,
      contentType: 'application/problem+json',
      body: JSON.stringify({ title: 'Fictional', status }),
    }),
  );
  const dialog = await openChangeRole(row, BOB);
  const choice = dialog.getByLabel('Role');
  await choice.selectOption({ label: role });
  const chosen = await choice.inputValue();
  for (const [answer, text] of [
    [403, 'You can only give and take away roles whose permissions you hold.'],
    [502, 'The role could not be changed.'],
  ] as const) {
    status = answer;
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(toast(page, 'error').filter({ hasText: text })).toBeVisible();
    await expect(choice).toHaveValue(chosen);
  }
  await page.unroute(member);
  await dialog.getByRole('button', { name: 'Cancel' }).last().click();
  await expect(dialog).toBeHidden();
}

/**
 * Nothing moves or fades any more, and axe finds nothing. With a tooltip open, `region` does not
 * apply: Radix renders it in a portal outside the landmarks (as in packages/ui's tests).
 */
async function expectAccessible(page: Page, what: string, tooltip = false): Promise<void> {
  await page.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
  });
  const axe = new AxeBuilder({ page });
  const { violations } = await (tooltip ? axe.disableRules(['region']) : axe).analyze();
  expect(
    violations.map((each) => `${each.id}: ${each.help}`),
    what,
  ).toEqual([]);
}

/**
 * The icons of a member's row: each says what it does in a tooltip, for the pointer and for the
 * keyboard, and the question before a removal can be answered with no.
 */
async function checkIcons(page: Page, row: Locator, who: string): Promise<void> {
  const change = row.getByRole('button', { name: `Change role of ${who}` });
  const remove = row.getByRole('button', { name: `Remove member ${who}` });
  // The open one: another that fades out may still be there.
  const tooltip = page.getByRole('tooltip').and(page.locator(':not([data-state="closed"])'));
  for (const [button, text] of [
    [change, 'Change role'],
    [remove, 'Remove'],
  ] as const) {
    await button.hover();
    await expect(tooltip).toHaveText(text);
    await page.mouse.move(0, 0, { steps: 5 });
    await expect(tooltip).toHaveCount(0);
  }
  await change.focus();
  await page.keyboard.press('Tab');
  await expect(remove).toBeFocused();
  await expect(tooltip).toHaveText('Remove');
  await page.keyboard.press('Shift+Tab');
  await expect(change).toBeFocused();
  await expect(tooltip).toHaveText('Change role');
  await expectAccessible(page, 'the members with a tooltip', true);

  // The role's dialog from the keyboard: nothing to save yet, the owner's role is no choice.
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: `Change role of ${who}` });
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await expect(dialog.getByRole('option', { name: 'owner' })).toHaveCount(0);
  await expectAccessible(page, 'the dialog for a role');
  // A choice that was not saved is forgotten.
  const role = dialog.getByLabel('Role');
  await role.selectOption({ index: 1 });
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(change).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  const deletions: string[] = [];
  const watch = (request: { method: () => string; url: () => string }): void => {
    if (request.method() === 'DELETE') deletions.push(request.url());
  };
  page.on('request', watch);
  await remove.focus();
  await page.keyboard.press('Enter');
  const question = page.getByRole('alertdialog');
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectAccessible(page, 'the question before a removal');
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  // Closed with the pointer, the question gives the focus back, and no tooltip comes with it.
  await remove.click();
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toBeHidden();
  await page.mouse.move(0, 0, { steps: 5 });
  await expect(remove).toBeFocused();
  await expect(tooltip).toHaveCount(0);
  await expect(row).toBeVisible();
  page.off('request', watch);
  expect(deletions).toEqual([]);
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
  test.setTimeout(200_000);
  const origin = String(baseURL);
  const alice = await signedIn(browser, 'alice', `/t/${NORTH.slug}`);
  await expect(alice.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const readers = unique('readers');
  const notes = unique('notes');
  let bobId = '';
  try {
    await withdrawAll(alice, origin);
    await makeRole(alice, readers, ['Get notifications']);
    await makeRole(alice, notes, ['Get notifications']);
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
    for (const colorScheme of ['dark', 'light'] as const) {
      await alice.emulateMedia({ colorScheme });
      await checkIcons(alice, row, BOB);
    }
    // At the narrowest phone, the row and the dialog fit.
    await alice.setViewportSize({ width: 320, height: 640 });
    const narrow = await openChangeRole(row, BOB);
    for (const element of [narrow, alice.locator('#members')]) {
      expect(await element.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    }
    await narrow.getByRole('button', { name: 'Cancel' }).last().click();
    await alice.setViewportSize({ width: 1280, height: 720 });
    await refuseChange(alice, row, readers);
    await changeRole(row, BOB, readers);
    await expect(roleBadges).toHaveText(readers);
    await expect(toast(alice, 'success').filter({ hasText: 'Role changed.' })).toBeVisible();
    // The running tenancy service published tenancy.member.added.v1: the gauge counts bob.
    await expect(async () => {
      expect(await membersUsed(alice)).toBe(usedBefore + 1);
    }).toPass({ timeout: 10_000 });

    // The activity says who gave it to whom (docs/adr/0061).
    await expect(async () => {
      await alice.goto(`${OVERVIEW}/activity`);
      await expect(alice.getByTestId('tenant-activity')).toContainText(
        `Alice Example gave ${BOB} the role ${readers}.`,
        { timeout: 1_000 },
      );
    }).toPass({ timeout: 30_000 });
    await expect(alice.getByTestId('tenant-activity')).toContainText(
      `${BOB} joined the workspace.`,
    );

    // Bob sees North, its members and its roles, but not its plan, and can change none of them.
    // What he may not do is not there, rather than disabled.
    await bob.goto(OVERVIEW);
    await expect(bob.getByTestId('tenant-name')).toHaveText(NORTH.name);
    await expect(bob.getByRole('heading', { name: 'Plan' })).toHaveCount(0);
    await bob.goto(MEMBERS);
    const main = bob.getByRole('main');
    const navigation = bob.getByRole('navigation', { name: 'Main navigation' });
    await expect(bob.getByTestId('tenant-members')).toContainText(BOB);
    await expect(bob.locator('#invitations')).toHaveCount(0);
    await expect(main.getByRole('button')).toHaveCount(0);
    await expect(main.getByRole('combobox')).toHaveCount(0);
    // The sidebar learns that he may not read the activity, and has no link to it: not at first, and
    // not once the answer is there and another page is shown.
    const answer = await bob.request.get(`/api/tenants/${NORTH.slug}/permissions`);
    expect(answer.status()).toBe(200);
    expect(await answer.text()).not.toContain('audit.records.read');
    // Nor in the page as the server sends it, unlike alice's (docs/adr/0064).
    const activityLink = `href="${OVERVIEW}/activity"`;
    const served = await (await bob.request.get(MEMBERS)).text();
    expect(served).toContain(`href="${MEMBERS}"`);
    expect(served).not.toContain(activityLink);
    // Again after a slow answer of the access service, which leaves the link to the browser.
    await expect(async () => {
      expect(await (await alice.request.get(MEMBERS)).text()).toContain(activityLink);
    }).toPass({ timeout: 20_000 });
    await bob.waitForLoadState('networkidle');
    const links = ['Home', 'Overview', 'Projects', 'Members', 'Roles', 'Billing', 'Settings'];
    await expect(navigation.getByRole('link')).toHaveText(links);
    await navigation.getByRole('link', { name: 'Roles' }).click();
    await expect(bob.getByRole('heading', { level: 1, name: 'Roles' })).toBeVisible();
    await expect(navigation.getByRole('link')).toHaveText(links);
    // The reader's view of the roles: what each one allows, and nothing to change.
    await expect(
      bob.getByRole('list', { name: `What the role ${readers} allows` }).getByRole('listitem'),
    ).toHaveText([
      'Get notifications – See the notifications of the workspace, and get them by email.',
    ]);
    await expect(bob.getByRole('form', { name: 'New role' })).toHaveCount(0);
    await expect(main.getByRole('button')).toHaveCount(0);
    await bob.goto(`${OVERVIEW}/activity`);
    await expect(bob.getByText('Your role does not allow you to see the activity')).toBeVisible();
    await expect(bob.getByTestId('tenant-activity')).toHaveCount(0);
    const json = { origin, 'content-type': 'application/json' };
    const created = await bob.request.post(`/api/tenants/${NORTH.slug}/roles`, {
      headers: json,
      data: { names: named(unique('bobs')), permissions: ['access.roles.read'] },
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
        data: { names: named(readers), permissions: ['audit.records.read'] },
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
    await permissionBox(edit, 'See plan and usage').check();
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(alice.getByText('Role saved.')).toBeVisible();
    await expect(async () => {
      await bob.goto(OVERVIEW);
      await expect(bob.getByRole('heading', { name: 'Plan' })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });

    // Another role: bob loses the plan, and still reads the roles.
    await alice.goto(MEMBERS);
    await changeRole(row, BOB, notes);
    await expect(roleBadges).toHaveText(notes);
    await expect(async () => {
      await bob.goto(OVERVIEW);
      await expect(bob.getByTestId('tenant-name')).toHaveText(NORTH.name, { timeout: 1_000 });
      await expect(bob.getByRole('heading', { name: 'Plan' })).toHaveCount(0, { timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await bob.goto(ROLES);
    await expect(bob.getByTestId('tenant-roles')).toContainText(readers);

    // He asked for the notifications by email. The role stops allowing him to read them, and with
    // that the emails end: they do not start again once he may (docs/adr/0069).
    const notesRole = `${north}/roles/${await roleIdOf(alice, notes)}`;
    const allow = async (permission: string): Promise<void> => {
      const saved = await alice.request.put(notesRole, {
        headers: { origin, 'content-type': 'application/json' },
        data: JSON.stringify({ names: named(notes), permissions: [permission] }),
      });
      expect(saved.status()).toBe(200);
    };
    await expect(async () => {
      // Also when the try before stopped halfway.
      await allow('notification.notifications.read');
      const asked = await bob.request.put(`${north}/email-subscription`, {
        headers: { origin, 'content-type': 'application/json' },
        data: JSON.stringify({ locale: 'en' }),
      });
      expect(asked.status()).toBe(200);
      await allow('entitlement.entitlements.read');
      // The services learn it through the broker.
      await expect(async () => {
        await bob.goto(OVERVIEW);
        await expect(bob.getByRole('heading', { name: 'Notifications' })).toHaveCount(0, {
          timeout: 1_000,
        });
      }).toPass({ timeout: 10_000 });
      await allow('notification.notifications.read');
      await expect(async () => {
        await bob.goto(`${OVERVIEW}/settings/general`);
        await expect(
          bob.getByTestId('email-subscription').locator('[data-subscribed]'),
        ).toHaveAttribute('data-subscribed', 'false', { timeout: 1_000 });
      }).toPass({ timeout: 5_000 });
    }).toPass({ timeout: 40_000 });

    // The owner stays: her row offers nothing, and the server refuses it too.
    const me = alice.getByTestId('tenant-member').filter({ hasText: '(you)' });
    await expect(me).toContainText('Owner');
    await expect(me.getByRole('button')).toHaveCount(0);
    const aliceId = (await me.getAttribute('data-subject')) ?? '';
    const last = await alice.request.delete(`${north}/members/${aliceId}`, { headers: { origin } });
    expect(last.status()).toBe(409);
    expect(await last.json()).toMatchObject({ code: 'last-owner' });
    // Bob can be removed, and North no longer exists for him.
    await removeThroughRow(row);
    await expect(row).toHaveCount(0);
    await expect(toast(alice, 'success').filter({ hasText: 'Member removed.' })).toBeVisible();
    expect((await bob.goto(`/t/${NORTH.slug}`))?.status()).toBe(404);
    await expect(async () => {
      expect(await membersUsed(alice)).toBe(usedBefore);
    }).toPass({ timeout: 10_000 });
    // He is no member any more, so the directory has no name for him.
    await expect(async () => {
      await alice.goto(`${OVERVIEW}/activity`);
      await expect(alice.getByTestId('tenant-activity')).toContainText(
        'Alice Example removed a member from the workspace.',
        { timeout: 1_000 },
      );
    }).toPass({ timeout: 30_000 });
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
    await makeRole(alice, managers, [
      'See roles',
      'See who has which role',
      'Give roles to members',
      'See members',
      'Invite and remove members',
      'See plan and usage',
    ]);
    await makeRole(alice, auditors, ['See activity']);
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
    // The owner's row offers him nothing.
    const owners = bob.getByTestId('tenant-member').filter({
      has: bob.getByTestId('member-roles').filter({ hasText: 'owner' }),
    });
    await expect(owners.first()).toBeVisible();
    await expect(owners.getByRole('button')).toHaveCount(0);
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
      await makeRole(alice, helpers, ['Get notifications']);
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
