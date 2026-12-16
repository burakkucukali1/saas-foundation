import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { NORTH, signInAsAlice, SOUTH, unique, WEST } from './support.ts';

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

async function createRole(page: Page, name: string): Promise<void> {
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create role' }).click();
  await expect(page.getByTestId('tenant-roles')).toContainText(name);
}

test('alice picks a tenant and sees only its data, never another tenant’s', async ({
  page,
  baseURL,
}) => {
  const violations = watchPolicy(page);
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page).toHaveURL(`${String(baseURL)}/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);

  // The switcher offers alice's tenants only.
  const switcher = page.getByLabel('Tenant', { exact: true });
  await expect(switcher.locator('option')).toHaveText([NORTH.name, SOUTH.name]);

  const northRole = unique('north');
  await createRole(page, northRole);

  // Switching shows South's data, and nothing of North's.
  await switcher.selectOption(SOUTH.slug);
  await expect(page).toHaveURL(`${String(baseURL)}/t/${SOUTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
  await expect(page.getByRole('heading', { name: 'Roles of this tenant' })).toBeVisible();
  await expect(page.getByText(northRole)).toHaveCount(0);
  const southRole = unique('south');
  await createRole(page, southRole);

  // And back: North still has its own role, and not South's.
  await page.getByLabel('Tenant', { exact: true }).selectOption(NORTH.slug);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  await expect(page.getByTestId('tenant-roles')).toContainText(northRole);
  await expect(page.getByText(southRole)).toHaveCount(0);

  // A fresh page load shows the same, from the server's prefetch.
  await page.reload();
  await expect(page.getByTestId('tenant-roles')).toContainText(northRole);
  await expect(page.getByText(southRole)).toHaveCount(0);

  // Deleting removes each role from its own tenant (and leaves no test roles behind).
  await page.getByRole('button', { name: `Delete role ${northRole}` }).click();
  await expect(page.getByText(northRole)).toHaveCount(0);
  await page.getByLabel('Tenant', { exact: true }).selectOption(SOUTH.slug);
  await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
  await page.getByRole('button', { name: `Delete role ${southRole}` }).click();
  await expect(page.getByText(southRole)).toHaveCount(0);

  expect(violations).toEqual([]);
});

test("bob's tenant does not exist for alice, in pages and in the API", async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, '/t/' + NORTH.slug);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  await page.goto('/');
  await expect(page.getByTestId('tenant-list')).toContainText(SOUTH.name);
  await expect(page.getByTestId('tenant-list')).not.toContainText(WEST.name);

  const response = await page.goto(`/t/${WEST.slug}`);
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId('not-found')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(WEST.name);

  // The same answer as for a tenant that does not exist at all.
  expect((await page.goto('/t/no-such-tenant'))?.status()).toBe(404);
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

test('a role cannot be created or deleted by a request from another site or as a form', async ({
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
});

test('the pages pass the axe checks and carry the security headers', async ({ page }) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const tenantPage = await new AxeBuilder({ page }).analyze();
  expect(tenantPage.violations.map((violation) => violation.id)).toEqual([]);

  const response = await page.goto('/');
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
  await expect(page.getByRole('link', { name: 'Anmelden' })).toBeVisible();
  await context.close();
});
