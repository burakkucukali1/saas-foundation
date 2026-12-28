import { expect, test } from '@playwright/test';
import { NORTH, signInAsAlice, SOUTH } from './support.ts';

// The tenant's plan and usage through the whole stack: the web app, Keycloak, and the tenancy,
// access and entitlement services as local processes (docs/adr/0019).

test("alice sees her tenant's plan and usage, read from the entitlement service", async ({
  page,
}) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  await expect(page.getByRole('heading', { name: 'Plan' })).toBeVisible();
  // Every tenant starts on the default plan. No control on the page sets it: an operator does, or
  // a subscription bought on the payment provider's page (billing.spec.ts).
  await expect(page.getByTestId('tenant-plan')).toHaveText('Free');
  // The members gauge comes from the tenancy service's events. A local database may hold tenants
  // made before the entitlement service ran, which it never heard of: so any count, with the limit.
  // The count itself is proven in services/entitlement (image test: consumer to database). The
  // browser's locale is English (Playwright's default, en-US), hence 1,000.
  await expect(page.getByTestId('tenant-usage-members')).toHaveText(/^\d+ of 3$/);
  await expect(page.getByTestId('tenant-usage-api-calls')).toHaveText('0 of 1,000');
  await expect(page.getByRole('button', { name: /plan/i })).toHaveCount(0);

  // The other tenant shows a panel too, after switching.
  await page.getByLabel('Tenant', { exact: true }).selectOption(SOUTH.slug);
  await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
  await expect(page.getByTestId('tenant-plan')).toHaveText('Free');
});
