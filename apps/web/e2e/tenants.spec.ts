import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  deleteRole,
  NORTH,
  openRoles,
  signInAsAlice,
  SOUTH,
  toast,
  unique,
  WEST,
} from './support.ts';

// Tenant isolation through the whole stack: the web app, Keycloak, and the tenancy and access
// services as local processes.

/** Content-Security-Policy violations the browser reported on a page. */
function watchPolicy(page: Page): string[] {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  return violations;
}

async function createRole(
  page: Page,
  name: string,
  permissions: readonly string[] = ['access.roles.read'],
): Promise<void> {
  const form = page.getByRole('form', { name: 'New role' });
  await form.getByLabel('Name', { exact: true }).fill(name);
  for (const permission of permissions) await form.getByLabel(permission).check();
  await form.getByRole('button', { name: 'Create role' }).click();
  await expect(page.getByTestId('tenant-roles')).toContainText(name);
  await expect(toast(page, 'success').filter({ hasText: 'Role created.' }).first()).toBeVisible();
}

test('alice picks a tenant and sees only its data, never another tenant’s', async ({
  page,
  baseURL,
}) => {
  const violations = watchPolicy(page);
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page).toHaveURL(`${String(baseURL)}/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);

  // The switcher offers alice's tenants and not West, where she is no member. Other tests and local
  // use may have given her more tenants, so the list is not compared whole.
  const switcher = page.getByLabel('Switch workspace');
  await expect(switcher.locator('option', { hasText: NORTH.name })).toHaveCount(1);
  await expect(switcher.locator('option', { hasText: SOUTH.name })).toHaveCount(1);
  await expect(switcher.locator('option', { hasText: WEST.name })).toHaveCount(0);

  await openRoles(page);
  const northRole = unique('north');
  const southRole = unique('south');
  try {
    await createRole(page, northRole);

    // Switching shows South's data, and nothing of North's.
    await switcher.selectOption(SOUTH.slug);
    await expect(page).toHaveURL(`${String(baseURL)}/t/${SOUTH.slug}`);
    await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
    await openRoles(page);
    await expect(page).toHaveURL(`${String(baseURL)}/t/${SOUTH.slug}/settings/roles`);
    await expect(page.getByRole('heading', { name: 'Roles of this workspace' })).toBeVisible();
    await expect(page.getByText(northRole)).toHaveCount(0);
    await createRole(page, southRole);

    // And back: North still has its own role, and not South's.
    await page.getByLabel('Switch workspace').selectOption(NORTH.slug);
    await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
    await openRoles(page);
    await expect(page.getByTestId('tenant-roles')).toContainText(northRole);
    await expect(page.getByText(southRole)).toHaveCount(0);

    // A fresh page load shows the same, from the server's prefetch.
    await page.reload();
    await expect(page.getByTestId('tenant-roles')).toContainText(northRole);
    await expect(page.getByText(southRole)).toHaveCount(0);

    // Deleting removes each role from its own tenant (and leaves no test roles behind).
    const roles = page.locator('#roles');
    await deleteRole(page, northRole);
    await expect(roles.getByText(northRole)).toHaveCount(0);
    await page.getByLabel('Switch workspace').selectOption(SOUTH.slug);
    await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
    await openRoles(page);
    await deleteRole(page, southRole);
    await expect(roles.getByText(southRole)).toHaveCount(0);
  } finally {
    await removeRoles(page, baseURL, NORTH.slug, [northRole]);
    await removeRoles(page, baseURL, SOUTH.slug, [southRole]);
  }

  expect(violations).toEqual([]);
});

/** Deletes, through the API, the roles of a tenant with these names that a test left behind. */
async function removeRoles(
  page: Page,
  baseURL: string | undefined,
  slug: string,
  names: readonly string[],
): Promise<void> {
  const listed = (await (await page.request.get(`/api/tenants/${slug}/roles`)).json()) as {
    items: { id: string; name: string }[];
  };
  for (const role of listed.items.filter((each) => names.includes(each.name))) {
    await page.request.delete(`/api/tenants/${slug}/roles/${role.id}`, {
      headers: { origin: String(baseURL) },
    });
  }
}

test('alice creates a role with several permissions, edits it, and deletes it', async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  await openRoles(page);
  const name = unique('editors');
  const renamed = unique('reviewers');
  const other = unique('other');
  try {
    const create = page.getByRole('form', { name: 'New role' });
    // Every permission of the catalog can be chosen, not only those of the system roles.
    for (const permission of ['access.roles.read', 'sample.notes.write', 'audit.records.read']) {
      await expect(create.getByLabel(permission)).toBeVisible();
    }
    // Without a permission, the role cannot be created.
    await create.getByLabel('Name', { exact: true }).fill(unique('empty'));
    await expect(create.getByRole('button', { name: 'Create role' })).toBeDisabled();
    // System roles are shown, but cannot be edited or deleted.
    await expect(page.getByRole('button', { name: 'Edit role owner' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete role owner' })).toHaveCount(0);

    await createRole(page, name, ['sample.notes.read', 'sample.notes.write']);
    const roles = page.getByTestId('tenant-roles');
    await expect(roles.getByRole('listitem').filter({ hasText: name })).toContainText(
      '2 permissions',
    );

    // Editing starts from the role as it is, and replaces its name and permissions.
    await page.getByRole('button', { name: `Edit role ${name}` }).click();
    const edit = page.getByRole('form', { name: `Edit role ${name}` });
    await expect(edit.getByLabel('sample.notes.read')).toBeChecked();
    await expect(edit.getByLabel('sample.notes.write')).toBeChecked();
    await expect(edit.getByLabel('audit.records.read')).not.toBeChecked();
    await edit.getByLabel('Name', { exact: true }).fill(renamed);
    await edit.getByLabel('sample.notes.write').uncheck();
    await edit.getByLabel('audit.records.read').check();
    await edit.getByLabel('access.roles.read').check();
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Role saved.')).toBeVisible();
    await expect(edit).toHaveCount(0);
    await expect(roles.getByRole('listitem').filter({ hasText: renamed })).toContainText(
      '3 permissions',
    );
    await expect(roles).not.toContainText(name);

    // The service keeps the edit: a fresh page shows it, with exactly the chosen permissions.
    await page.reload();
    await page.getByRole('button', { name: `Edit role ${renamed}` }).click();
    const again = page.getByRole('form', { name: `Edit role ${renamed}` });
    await expect(again.getByLabel('sample.notes.write')).not.toBeChecked();
    await expect(again.getByLabel('audit.records.read')).toBeChecked();
    // A name another role has is refused, and nothing changes.
    await again.getByRole('button', { name: 'Cancel' }).click();
    await createRole(page, other);
    await page.getByRole('button', { name: `Edit role ${renamed}` }).click();
    const clash = page.getByRole('form', { name: `Edit role ${renamed}` });
    await clash.getByLabel('Name', { exact: true }).fill(other);
    await clash.getByRole('button', { name: 'Save' }).click();
    // Said at the name, as when a role is created, and in no toast.
    await expect(clash.getByRole('alert')).toHaveText('A role with this name exists already.');
    await expect(clash.getByLabel('Name', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    const taken = page.getByRole('form', { name: 'New role' });
    await taken.getByLabel('Name', { exact: true }).fill(other);
    await taken.getByLabel('access.roles.read').check();
    await taken.getByRole('button', { name: 'Create role' }).click();
    await expect(taken.getByRole('alert')).toHaveText('A role with this name exists already.');
    await expect(taken.getByLabel('Name', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    await expect(toast(page, 'error')).toHaveCount(0);
    // Another name takes the message away.
    await taken.getByLabel('Name', { exact: true }).fill(unique('free'));
    await expect(taken.getByRole('alert')).toHaveCount(0);
    await clash.getByRole('button', { name: 'Cancel' }).click();
    await expect(roles).toContainText(renamed);

    // The question can be left, and then nothing happens.
    const ask = page.getByRole('button', { name: `Delete role ${renamed}` });
    await ask.click();
    const question = page.getByRole('alertdialog', { name: `Delete the role ${renamed}?` });
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    const deletions: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'DELETE') deletions.push(request.url());
    });
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(ask).toBeFocused();
    await ask.click();
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);
    expect(deletions).toEqual([]);
    await expect(roles).toContainText(renamed);

    for (const role of [renamed, other]) {
      await deleteRole(page, role);
      await expect(
        toast(page, 'success').filter({ hasText: `Role ${role} deleted.` }),
      ).toBeVisible();
      await expect(roles.getByText(role)).toHaveCount(0);
    }
  } finally {
    await removeRoles(page, baseURL, NORTH.slug, [name, renamed, other]);
  }
});

test("bob's tenant does not exist for alice, in pages and in the API", async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, '/t/' + NORTH.slug);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  await page.goto('/app');
  await expect(page.getByTestId('tenant-list')).toContainText(SOUTH.name);
  await expect(page.getByTestId('tenant-list')).not.toContainText(WEST.name);

  // In the app's frame (docs/adr/0042), with her own sidebar and the way back to the app's home.
  const response = await page.goto(`/t/${WEST.slug}`);
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId('not-found')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(WEST.name);
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  await expect(page.getByTestId('header-user')).toContainText('alice');
  await expect(page.getByRole('link', { name: 'Back to the start page' })).toHaveAttribute(
    'href',
    '/app',
  );
  const foreignPage = await page.locator('main').innerText();

  // The same answer as for a tenant that does not exist at all.
  expect((await page.goto('/t/no-such-tenant'))?.status()).toBe(404);
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  expect(await page.locator('main').innerText()).toBe(foreignPage);
  const foreign = await page.request.get(`/api/tenants/${WEST.slug}/roles`);
  const missing = await page.request.get('/api/tenants/no-such-tenant/roles');
  expect(foreign.status()).toBe(404);
  expect(missing.status()).toBe(404);
  expect(await foreign.json()).toEqual(await missing.json());

  // Writing into bob's tenant fails the same way, even as a well-formed request from our pages.
  const write = (slug: string) =>
    page.request.post(`/api/tenants/${slug}/roles`, {
      headers: { origin: String(baseURL), 'content-type': 'application/json' },
      data: JSON.stringify({ name: unique('intruder'), permissions: ['access.roles.read'] }),
    });
  const intrusion = await write(WEST.slug);
  const nowhere = await write('no-such-tenant');
  expect(intrusion.status()).toBe(404);
  expect(await intrusion.json()).toEqual(await nowhere.json());

  // And deleting in it, too.
  const remove = (slug: string) =>
    page.request.delete(`/api/tenants/${slug}/roles/${randomUUID()}`, {
      headers: { origin: String(baseURL) },
    });
  const foreignDelete = await remove(WEST.slug);
  const nowhereDelete = await remove('no-such-tenant');
  expect(foreignDelete.status()).toBe(404);
  expect(await foreignDelete.json()).toEqual(await nowhereDelete.json());

  // And editing in it.
  const edit = (slug: string) =>
    page.request.put(`/api/tenants/${slug}/roles/${randomUUID()}`, {
      headers: { origin: String(baseURL), 'content-type': 'application/json' },
      data: JSON.stringify({ name: unique('intruder'), permissions: ['access.roles.read'] }),
    });
  const foreignEdit = await edit(WEST.slug);
  const nowhereEdit = await edit('no-such-tenant');
  expect(foreignEdit.status()).toBe(404);
  expect(await foreignEdit.json()).toEqual(await nowhereEdit.json());
});

test("a role of one of alice's tenants cannot be deleted through her other tenant", async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const headers = { origin: String(baseURL) };
  const created = await page.request.post(`/api/tenants/${NORTH.slug}/roles`, {
    headers: { ...headers, 'content-type': 'application/json' },
    data: JSON.stringify({ name: unique('crossing'), permissions: ['access.roles.read'] }),
  });
  expect(created.status()).toBe(201);
  const { id: roleId } = (await created.json()) as { id: string };
  try {
    // South is alice's too, but the role is North's: the web app asks in South, which has no such role.
    const crossing = await page.request.delete(`/api/tenants/${SOUTH.slug}/roles/${roleId}`, {
      headers,
    });
    expect(crossing.status()).toBe(404);
    const northRoles = await page.request.get(`/api/tenants/${NORTH.slug}/roles`);
    expect(JSON.stringify(await northRoles.json())).toContain(roleId);
    // Nor edited through it: the role keeps its name.
    const json = { ...headers, 'content-type': 'application/json' };
    const edit = (slug: string, id: string) =>
      page.request.put(`/api/tenants/${slug}/roles/${id}`, {
        headers: json,
        data: JSON.stringify({ name: unique('crossed'), permissions: ['access.roles.read'] }),
      });
    expect((await edit(SOUTH.slug, roleId)).status()).toBe(404);
    const unchanged = await page.request.get(`/api/tenants/${NORTH.slug}/roles`);
    const items = ((await unchanged.json()) as { items: { id: string; name: string }[] }).items;
    expect(items.find((each) => each.id === roleId)?.name).toMatch(/^crossing-/);
    // A system role is not one of the tenant's roles: it cannot be edited.
    expect((await edit(NORTH.slug, 'owner')).status()).toBe(404);
    expect((await edit(NORTH.slug, 'not-a-uuid')).status()).toBe(404);
    // A role id that is not one is not found either.
    const malformed = await page.request.delete(`/api/tenants/${NORTH.slug}/roles/not-a-uuid`, {
      headers,
    });
    expect(malformed.status()).toBe(404);
  } finally {
    const removed = await page.request.delete(`/api/tenants/${NORTH.slug}/roles/${roleId}`, {
      headers,
    });
    expect(removed.status()).toBe(204);
  }
});

test('a role cannot be created, edited or deleted by a request from another site or as a form', async ({
  page,
  request,
  baseURL,
}) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const url = `/api/tenants/${NORTH.slug}/roles`;
  const body = JSON.stringify({ name: unique('forged'), permissions: ['access.roles.read'] });
  const foreign = await page.request.post(url, {
    headers: { origin: 'http://evil.example.test', 'content-type': 'application/json' },
    data: body,
  });
  expect(foreign.status()).toBe(403);
  const form = await page.request.post(url, {
    headers: { origin: String(baseURL), 'content-type': 'application/x-www-form-urlencoded' },
    data: 'name=forged',
  });
  expect(form.status()).toBe(403);
  // A body that is not a role is refused before any service is called.
  const invalid = await page.request.post(url, {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: JSON.stringify({ name: 'Not A Role Name', permissions: [] }),
  });
  expect(invalid.status()).toBe(422);
  // Without a session, nothing is answered or created either, even for a well-formed request.
  expect((await request.get(url)).status()).toBe(401);
  const anonymous = await request.post(url, {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: body,
  });
  expect(anonymous.status()).toBe(401);
  // A DELETE needs our Origin, and a session.
  const roleUrl = `${url}/${randomUUID()}`;
  const foreignDelete = await page.request.delete(roleUrl, {
    headers: { origin: 'http://evil.example.test' },
  });
  expect(foreignDelete.status()).toBe(403);
  expect((await page.request.delete(roleUrl)).status()).toBe(403);
  const anonymousDelete = await request.delete(roleUrl, { headers: { origin: String(baseURL) } });
  expect(anonymousDelete.status()).toBe(401);
  // A PUT needs our Origin, a JSON role, and a session.
  const foreignEdit = await page.request.put(roleUrl, {
    headers: { origin: 'http://evil.example.test', 'content-type': 'application/json' },
    data: body,
  });
  expect(foreignEdit.status()).toBe(403);
  const formEdit = await page.request.put(roleUrl, {
    headers: { origin: String(baseURL), 'content-type': 'application/x-www-form-urlencoded' },
    data: 'name=forged',
  });
  expect(formEdit.status()).toBe(403);
  const invalidEdit = await page.request.put(roleUrl, {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: JSON.stringify({ name: 'forged', permissions: [] }),
  });
  expect(invalidEdit.status()).toBe(422);
  const anonymousEdit = await request.put(roleUrl, {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: body,
  });
  expect(anonymousEdit.status()).toBe(401);
  // A body over the size limit is refused before it is read.
  const oversizedEdit = await page.request.put(roleUrl, {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: JSON.stringify({ name: 'forged', permissions: ['x'.repeat(64 * 1024)] }),
  });
  expect(oversizedEdit.status()).toBe(413);
});

test('the pages pass the axe checks and carry the security headers', async ({ page }) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const tenantPage = await new AxeBuilder({ page }).analyze();
  expect(tenantPage.violations.map((violation) => violation.id)).toEqual([]);

  const response = await page.goto('/app');
  const headers = response?.headers() ?? {};
  expect(headers['content-security-policy']).toMatch(
    /script-src 'self' 'nonce-[^']+' 'strict-dynamic'/,
  );
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['x-content-type-options']).toBe('nosniff');
  const home = await new AxeBuilder({ page }).analyze();
  expect(home.violations.map((violation) => violation.id)).toEqual([]);
});

test('the browser’s language picks the locale', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'de-DE' });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByRole('banner').getByRole('link', { name: 'Anmelden' })).toBeVisible();
  await context.close();
});
