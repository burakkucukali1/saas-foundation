import { expect, test } from '@playwright/test';
import { listMailpit } from '@workspace/testing';
import { NORTH, password, sidebar, signInAsAlice, SIGNUP_USER, toast, unique } from './support.ts';

// A tenant of one's own through the whole stack (docs/adr/0039): a user with a verified address and
// no tenant makes one on the home page. The tenancy service runs the provisioning saga, the access
// service makes the user its owner, the entitlement service starts it on the Solo plan, and the
// notification service sends the welcome email through Mailpit. The user is new every run.

const MAILPIT = process.env['E2E_MAILPIT_URL'] ?? '';

test('a user without a tenant makes one, owns it, starts on Solo and is welcomed', async ({
  page,
}) => {
  expect(SIGNUP_USER, 'E2E_SIGNUP_USER (run with pnpm web:e2e)').not.toBe('');
  expect(MAILPIT, 'E2E_MAILPIT_URL (run with pnpm web:e2e)').not.toBe('');
  const slug = SIGNUP_USER;
  const name = `Studio of ${SIGNUP_USER}`;

  // From the landing page's call to action, through the sign-in, to the app's home (docs/adr/0042).
  await page.goto('/');
  await page.getByRole('link', { name: 'Get started' }).first().click();
  await expect(page.locator('#kc-form-login')).toBeVisible();
  await page.locator('#username').fill(SIGNUP_USER);
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/app$/);
  const form = page.getByTestId('create-tenant');
  await expect(form).toBeVisible();
  await form.getByLabel('Name', { exact: true }).fill(name);
  const address = form.getByLabel('Address name');
  const submit = form.getByRole('button', { name: 'Create workspace' });
  // North's address name is taken: said at the field, by the service, and in no toast.
  await address.fill(NORTH.slug);
  await submit.click();
  await expect(form.getByRole('alert')).toHaveText('This address name is taken.');
  await expect(address).toHaveAttribute('aria-invalid', 'true');
  await expect(toast(page, 'error')).toHaveCount(0);
  await address.fill(slug);
  await expect(form.getByRole('alert')).toHaveCount(0);
  const asked = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/api/tenants'),
  );
  await submit.click();
  // The language the page is in, for the welcome email.
  expect((await asked).postDataJSON()).toEqual({ slug, name, locale: 'en' });

  // The tenant opens, and its owner may see everything in it.
  await expect(page).toHaveURL(new RegExp(`/t/${slug}$`), { timeout: 45_000 });
  // The toast of the form outlives the navigation.
  await expect(toast(page, 'success')).toHaveText(`${name} is ready.`);
  await expect(page.getByTestId('tenant-name')).toHaveText(name);
  // The sidebar knows it too, without a reload (docs/adr/0051).
  await expect(sidebar(page).getByTestId('workspace-name')).toHaveText(name);
  await expect(sidebar(page).getByRole('link', { name: 'Billing' })).toHaveAttribute(
    'href',
    `/t/${slug}/billing`,
  );
  await sidebar(page).getByRole('link', { name: 'Members' }).click();
  await expect(page.getByTestId('tenant-member')).toContainText('(you)');
  await expect(page.getByRole('button', { name: 'Invite member' })).toBeVisible();
  await sidebar(page).getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByTestId('tenant-name')).toHaveText(name);

  // The plan comes with the provisioned event, a moment after the tenant is active.
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId('tenant-plan')).toHaveText('Solo', { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('tenant-usage-members')).toHaveText('1 of 1');

  // Queued, and sent by the notification service's dispatcher soon after (docs/adr/0048).
  await expect(async () => {
    const mails = await listMailpit(MAILPIT);
    expect(
      mails.some(
        (mail) =>
          mail.subject === `Welcome to ${name}` && mail.to.includes(`${SIGNUP_USER}@example.test`),
      ),
    ).toBe(true);
  }).toPass({ timeout: 30_000 });

  // A second tenant is refused: the form is gone, since the user has one now, and asking anyway is
  // refused by the service.
  await page.goto('/app');
  await expect(page.getByTestId('tenant-list')).toContainText(name);
  await expect(page.getByTestId('create-tenant')).toHaveCount(0);
  const second = await page.request.post('/api/tenants', {
    headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ slug: `${slug}-two`, name: 'Second', locale: 'en' }),
  });
  expect(second.status()).toBe(409);
});

test('a tenant is made by no request from another site, as a form, without a session, or for a member', async ({
  page,
  request,
  baseURL,
}) => {
  const slug = unique('e2e-refused');
  const body = JSON.stringify({ slug, name: 'Refused', locale: 'en' });
  const json = { origin: String(baseURL), 'content-type': 'application/json' };
  // Alice is a member of North already.
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  const foreign = await page.request.post('/api/tenants', {
    headers: { ...json, origin: 'http://evil.example.test' },
    data: body,
  });
  expect(foreign.status()).toBe(403);
  const form = await page.request.post('/api/tenants', {
    headers: { ...json, 'content-type': 'application/x-www-form-urlencoded' },
    data: `slug=${slug}`,
  });
  expect(form.status()).toBe(403);
  const invalid = await page.request.post('/api/tenants', {
    headers: json,
    data: JSON.stringify({ slug: 'Not A Slug', name: 'Refused', locale: 'en' }),
  });
  expect(invalid.status()).toBe(422);
  expect((await request.post('/api/tenants', { headers: json, data: body })).status()).toBe(401);
  expect((await page.request.post('/api/tenants', { headers: json, data: body })).status()).toBe(
    409,
  );
  // None of them made the tenant.
  expect((await page.goto(`/t/${slug}`))?.status()).toBe(404);
});
