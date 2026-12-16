import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Tenant isolation through the whole stack: the web app, Keycloak, and the tenancy and access
// services as local processes. `pnpm web:e2e` provisions the tenants first
// (tooling/scripts/src/web/e2e-fixtures.ts): alice owns North and South, bob owns West.

const password = process.env['E2E_USER_PASSWORD'] ?? '';
const NORTH = { slug: 'e2e-north', name: 'North (e2e)' };
const SOUTH = { slug: 'e2e-south', name: 'South (e2e)' };
const WEST = { slug: 'e2e-west', name: 'West (e2e)' };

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

async function signInAsAlice(page: Page, path: string): Promise<void> {
  expect(password, 'E2E_USER_PASSWORD (run with pnpm web:e2e)').not.toBe('');
  await page.goto(path);
  await expect(page.locator('#kc-form-login')).toBeVisible();
  await page.locator('#username').fill('alice');
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
}

/** A role name nobody else uses, so runs against the same local data stay apart. */
const unique = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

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
});

test('a role cannot be created by a request from another site or as a form', async ({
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
