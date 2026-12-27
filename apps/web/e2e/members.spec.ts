import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { NORTH, signInAs, unique } from './support.ts';

// Members who are not the owner (docs/adr/0024): alice, North's owner, adds bob with a role of
// North's own. Bob can do what that role allows and nothing else, and an edit of the role reaches
// the services that cached bob's decisions through access.role.changed.v1 (docs/adr/0023), well
// before their cache would forget on its own (30 s).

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
  const form = page.getByRole('form', { name: 'New role' });
  await form.getByLabel('Name', { exact: true }).fill(name);
  for (const permission of permissions) await form.getByLabel(permission).check();
  await form.getByRole('button', { name: 'Create role' }).click();
  await expect(page.getByTestId('tenant-roles')).toContainText(name);
}

async function bobsId(browser: Browser): Promise<{ bob: Page; bobId: string }> {
  const bob = await signedIn(browser, 'bob', '/account');
  const bobId = (await bob.getByTestId('user-id').textContent())?.trim() ?? '';
  expect(bobId).not.toBe('');
  return { bob, bobId };
}

interface Listed {
  readonly items: readonly { readonly subject: string }[];
}

async function memberSubjects(page: Page): Promise<string[]> {
  const listed = (await (
    await page.request.get(`/api/tenants/${NORTH.slug}/members`)
  ).json()) as Listed;
  return listed.items.map((member) => member.subject);
}

/** Takes the given members and roles out of North again, as alice; what is not there is skipped. */
async function cleanUp(
  alice: Page,
  origin: string,
  subjects: readonly string[],
  roleNames: readonly string[],
): Promise<void> {
  const present = await memberSubjects(alice);
  for (const subject of subjects.filter((each) => present.includes(each))) {
    await alice.request.delete(
      `/api/tenants/${NORTH.slug}/members/${encodeURIComponent(subject)}`,
      {
        headers: { origin },
      },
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

/** The members gauge of the plan panel: kept by the entitlement service from tenancy's events. */
async function membersUsed(page: Page): Promise<number> {
  const text = (await page.getByTestId('tenant-usage-members').textContent()) ?? '';
  const used = /^(\d+) /.exec(text)?.[1];
  if (used === undefined) throw new Error(`no member count in "${text}"`);
  return Number(used);
}

test('bob, added to North with a role of its own, can do what the role allows and no more', async ({
  browser,
  baseURL,
}) => {
  // Two signed-in browsers and several waits for events (each well under the cache's 30 s).
  test.setTimeout(90_000);
  const origin = String(baseURL);
  const { bob, bobId } = await bobsId(browser);
  const alice = await signedIn(browser, 'alice', `/t/${NORTH.slug}`);
  await expect(alice.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const readers = unique('readers');
  const notes = unique('notes');
  try {
    await createRole(alice, readers, ['access.roles.read']);
    await createRole(alice, notes, ['sample.notes.read']);
    // The gauge may count tenants made before the entitlement service ran: compare, do not assume.
    const usedBefore = await membersUsed(alice);

    // Not yet a member: North does not exist for bob.
    expect((await bob.goto(`/t/${NORTH.slug}`))?.status()).toBe(404);

    const add = alice.getByRole('form', { name: 'Add a member' });
    await add.getByLabel('User ID').fill(bobId);
    await add.getByLabel('Role', { exact: true }).selectOption({ label: readers });
    await add.getByRole('button', { name: 'Add member' }).click();
    await expect(add.getByText('Member added.')).toBeVisible();
    const row = alice.getByTestId('tenant-member').filter({ hasText: bobId });
    await expect(row).toContainText(readers);
    // Adding bob twice is refused.
    await add.getByLabel('User ID').fill(bobId);
    await add.getByRole('button', { name: 'Add member' }).click();
    await expect(add.getByRole('alert')).toContainText('member already');
    // The running tenancy service published tenancy.member.added.v1: the gauge counts bob.
    await expect(async () => {
      await alice.reload();
      expect(await membersUsed(alice)).toBe(usedBefore + 1);
    }).toPass({ timeout: 10_000 });

    // Bob sees North and its roles, but not its plan or its members, and cannot change roles.
    await bob.goto(`/t/${NORTH.slug}`);
    await expect(bob.getByTestId('tenant-name')).toHaveText(NORTH.name);
    await expect(bob.getByTestId('tenant-roles')).toContainText(readers);
    await expect(bob.getByRole('heading', { name: 'Plan' })).toHaveCount(0);
    // The sidebar's #members leads to a card that says why there is nothing to see.
    await expect(bob.locator('#members')).toContainText('your role does not allow it');
    await expect(bob.getByRole('form', { name: 'Add a member' })).toHaveCount(0);
    const sidebar = bob.getByRole('navigation', { name: 'Main navigation' });
    for (const href of await sidebar
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''))) {
      const hash = href.split('#')[1];
      if (hash !== undefined) await expect(bob.locator(`#${hash}`)).toHaveCount(1);
    }
    const json = { origin, 'content-type': 'application/json' };
    const created = await bob.request.post(`/api/tenants/${NORTH.slug}/roles`, {
      headers: json,
      data: { name: unique('bobs'), permissions: ['access.roles.read'] },
    });
    expect(created.status()).toBe(403);
    expect((await bob.request.get(`/api/tenants/${NORTH.slug}/members`)).status()).toBe(403);
    const intrusion = await bob.request.post(`/api/tenants/${NORTH.slug}/members`, {
      headers: json,
      data: { subject: 'fictional-intruder', role: { kind: 'system', key: 'owner' } },
    });
    expect(intrusion.status()).toBe(403);

    // Alice gives the role the plan's permission: bob sees the plan without waiting for the cache.
    await alice.getByRole('button', { name: `Edit role ${readers}` }).click();
    const edit = alice.getByRole('form', { name: `Edit role ${readers}` });
    await edit.getByLabel('entitlement.entitlements.read').check();
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(alice.getByText('Role saved.')).toBeVisible();
    await expect(async () => {
      await bob.reload();
      await expect(bob.getByRole('heading', { name: 'Plan' })).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });

    // Another role: bob loses the roles he could read.
    await row.getByLabel(`Role of ${bobId}`, { exact: true }).selectOption({ label: notes });
    await row.getByRole('button', { name: `Change role of ${bobId}` }).click();
    await expect(row).toContainText(notes);
    await expect(async () => {
      await bob.reload();
      await expect(bob.getByText('The roles could not be loaded.')).toBeVisible({
        timeout: 1_000,
      });
    }).toPass({ timeout: 10_000 });

    // The last owner stays; bob can be removed, and North no longer exists for him.
    const me = alice.getByTestId('tenant-member').filter({ hasText: 'you' });
    await me.getByRole('button', { name: /^Remove member / }).click();
    await expect(me.getByRole('alert')).toContainText('last owner cannot be removed');
    await row.getByRole('button', { name: `Remove member ${bobId}` }).click();
    await expect(alice.getByTestId('tenant-members')).not.toContainText(bobId);
    expect((await bob.goto(`/t/${NORTH.slug}`))?.status()).toBe(404);
    await expect(async () => {
      await alice.reload();
      expect(await membersUsed(alice)).toBe(usedBefore);
    }).toPass({ timeout: 10_000 });
  } finally {
    await cleanUp(alice, origin, [bobId], [readers, notes]);
  }
});

test('bob, who may manage members, cannot give or take more than he holds', async ({
  browser,
  baseURL,
}) => {
  const origin = String(baseURL);
  const { bob, bobId } = await bobsId(browser);
  const alice = await signedIn(browser, 'alice', `/t/${NORTH.slug}`);
  await expect(alice.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const managers = unique('managers');
  const stranger = unique('fictional-stranger');
  const json = { origin, 'content-type': 'application/json' };
  try {
    await createRole(alice, managers, [
      'access.roles.read',
      'access.assignments.read',
      'access.assignments.manage',
      'tenancy.members.read',
      'tenancy.members.manage',
      'entitlement.entitlements.read',
    ]);
    const roles = (await (await alice.request.get(`/api/tenants/${NORTH.slug}/roles`)).json()) as {
      items: { id: string; name: string }[];
    };
    const roleId = roles.items.find((each) => each.name === managers)?.id ?? '';
    const added = await alice.request.post(`/api/tenants/${NORTH.slug}/members`, {
      headers: json,
      data: { subject: bobId, role: { kind: 'tenant', roleId } },
    });
    expect(added.status()).toBe(204);

    await bob.goto(`/t/${NORTH.slug}`);
    await expect(bob.getByRole('heading', { name: 'Members' })).toBeVisible();
    // Adding someone as owner: the membership is made, the role refused, the membership taken back.
    const asOwner = await bob.request.post(`/api/tenants/${NORTH.slug}/members`, {
      headers: json,
      data: { subject: stranger, role: { kind: 'system', key: 'owner' } },
    });
    expect(asOwner.status()).toBe(403);
    expect(await memberSubjects(alice)).not.toContain(stranger);
    // Nor himself, nor taking alice's owner role away.
    const promoted = await bob.request.put(`/api/tenants/${NORTH.slug}/members/${bobId}`, {
      headers: json,
      data: { role: { kind: 'system', key: 'owner' } },
    });
    expect(promoted.status()).toBe(403);
    const aliceId = (await memberSubjects(alice)).find((subject) => subject !== bobId) ?? '';
    const removed = await bob.request.delete(`/api/tenants/${NORTH.slug}/members/${aliceId}`, {
      headers: { origin },
    });
    expect(removed.status()).toBe(403);
    expect(await memberSubjects(alice)).toContain(aliceId);
    // A role for someone who is not a member is refused too.
    const outsider = await bob.request.put(`/api/tenants/${NORTH.slug}/members/${stranger}`, {
      headers: json,
      data: { role: { kind: 'tenant', roleId } },
    });
    expect(outsider.status()).toBe(404);
  } finally {
    await cleanUp(alice, origin, [bobId, stranger], [managers]);
  }
});

test("North's plan allows three members, and a fourth is refused", async ({ browser, baseURL }) => {
  // Many requests, then the clean-up: like the long test above, more than the 30 s default.
  test.setTimeout(90_000);
  const origin = String(baseURL);
  const alice = await signedIn(browser, 'alice', `/t/${NORTH.slug}`);
  await expect(alice.getByTestId('tenant-plan')).toHaveText('Free');
  const json = { origin, 'content-type': 'application/json' };
  const readers = unique('readers');
  const extra: string[] = [];
  try {
    await createRole(alice, readers, ['access.roles.read']);
    const roles = (await (await alice.request.get(`/api/tenants/${NORTH.slug}/roles`)).json()) as {
      items: { id: string; name: string }[];
    };
    const role = { kind: 'tenant', roleId: roles.items.find((each) => each.name === readers)?.id };
    // Fill North up to the free plan's limit of 3, with fictional subjects.
    for (let count = (await memberSubjects(alice)).length; count < 3; count += 1) {
      const subject = unique('fictional-member');
      extra.push(subject);
      const added = await alice.request.post(`/api/tenants/${NORTH.slug}/members`, {
        headers: json,
        data: { subject, role },
      });
      expect(added.status()).toBe(204);
    }
    await alice.reload();
    const add = alice.getByRole('form', { name: 'Add a member' });
    const fourth = unique('fictional-member');
    extra.push(fourth);
    await add.getByLabel('User ID').fill(fourth);
    await add.getByLabel('Role', { exact: true }).selectOption({ label: readers });
    await add.getByRole('button', { name: 'Add member' }).click();
    await expect(add.getByRole('alert')).toContainText('plan allows no more members');
    expect(await memberSubjects(alice)).not.toContain(fourth);
  } finally {
    await cleanUp(alice, origin, extra, [readers]);
  }
});

test('the member routes refuse requests from other origins and malformed ones', async ({
  browser,
  baseURL,
}) => {
  const alice = await signedIn(browser, 'alice', `/t/${NORTH.slug}`);
  await expect(alice.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const url = `/api/tenants/${NORTH.slug}/members`;
  const data = { subject: 'fictional-member', role: { kind: 'system', key: 'owner' } };
  const foreign = await alice.request.post(url, {
    headers: { origin: 'http://evil.example.test', 'content-type': 'application/json' },
    data,
  });
  expect(foreign.status()).toBe(403);
  const form = await alice.request.post(url, {
    headers: { origin: String(baseURL), 'content-type': 'application/x-www-form-urlencoded' },
    data: 'subject=fictional-member',
  });
  expect(form.status()).toBe(403);
  const invalid = await alice.request.post(url, {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: { subject: 'with spaces', role: { kind: 'system', key: 'owner' } },
  });
  expect(invalid.status()).toBe(422);
  const foreignDelete = await alice.request.delete(`${url}/fictional-member`, {
    headers: { origin: 'http://evil.example.test' },
  });
  expect(foreignDelete.status()).toBe(403);
  const foreignChange = await alice.request.put(`${url}/fictional-member`, {
    headers: { origin: 'http://evil.example.test', 'content-type': 'application/json' },
    data: { role: { kind: 'system', key: 'owner' } },
  });
  expect(foreignChange.status()).toBe(403);
});
