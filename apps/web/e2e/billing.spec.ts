import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  assignPlan,
  EAST,
  NORTH,
  pickLanguage,
  sidebar,
  signInAs,
  toast,
  WEST,
} from './support.ts';

// Billing through the whole stack with the fake payment provider (docs/adr/0037): alice buys the
// team plan on the provider's hosted page; the provider's webhook reaches the billing service,
// which publishes the subscription; the entitlement service puts the tenant on the team plan, and
// the member limit rises. East is this test's tenant: no other test reads or changes its plan.

const BILLING_PAGE = new RegExp(`/t/${EAST.slug}/billing$`);

/** Reloads the billing page until the plan panel shows `plan`: the change arrives by events. */
async function expectPlan(page: Page, plan: string): Promise<void> {
  await expect
    .poll(
      async () => {
        await page.reload();
        return (await page.getByTestId('tenant-plan').textContent())?.trim();
      },
      { timeout: 30_000 },
    )
    .toBe(plan);
}

/** The page passes axe and is no wider than the window. */
async function expectAccessible(page: Page): Promise<void> {
  // Half faded in or changing its colours, a text has less contrast than it will have.
  await page.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
  });
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.map((each) => `${each.id}: ${each.help}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(
    1,
  );
}

/** Ends a running subscription in the provider's portal, if there is one; back on the page. */
async function endSubscriptionIfAny(page: Page): Promise<boolean> {
  const portal = page.getByRole('button', { name: 'Manage payment' });
  if ((await portal.count()) === 0) return false;
  await portal.click();
  await page.getByRole('button', { name: 'End subscription now' }).click();
  await expect(page).toHaveURL(BILLING_PAGE);
  await expect(page.getByTestId('billing-subscription')).toHaveText(
    'This workspace has no subscription.',
  );
  return true;
}

test('alice buys the team plan on the provider’s page, and the member limit rises', async ({
  page,
}) => {
  // Several waits for events, each up to 30 s, and axe on two pages in both modes.
  test.setTimeout(180_000);
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text());
  });
  await signInAs(page, 'alice', `/t/${EAST.slug}`);
  await sidebar(page).getByRole('link', { name: 'Billing' }).click();
  await expect(page).toHaveURL(BILLING_PAGE);
  await expect(page.getByRole('main')).toContainText(EAST.name);
  await expect(page.getByRole('heading', { name: 'Subscription' })).toBeVisible();

  // From a known state: no subscription (a stopped run may have left one), on the solo plan.
  if (await endSubscriptionIfAny(page)) await expectPlan(page, 'Free');
  assignPlan(EAST.slug, 'solo');
  await expectPlan(page, 'Solo');
  await expect(page.getByTestId('tenant-usage-members')).toHaveText('1 of 1');

  // The sidebar offers the upgrade while there is one to buy (docs/adr/0051).
  const upgrade = sidebar(page).getByTestId('upgrade');
  await expect(upgrade).toContainText('Upgrade plan');
  await expect(upgrade).toContainText('Unlock all features');
  await page.goto(`/t/${EAST.slug}`);
  await upgrade.click();
  await expect(page).toHaveURL(BILLING_PAGE);

  try {
    // The provider's hosted page: the price, and payment there; this app never sees card data.
    await page.getByRole('button', { name: 'Buy Team' }).click();
    await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible();
    await expect(page.getByText('19.00 EUR a month')).toBeVisible();
    // The browser is back before the webhook: the first answer still offers the upgrade. The button
    // goes by itself soon after, without a reload (docs/adr/0051).
    let answers = 0;
    const offers = /\/billing\/upgrade$/;
    await page.route(offers, async (route) => {
      answers += 1;
      if (answers === 1) await route.fulfill({ json: { available: true } });
      else await route.continue();
    });
    await page.getByRole('button', { name: 'Pay' }).click();
    await expect(page).toHaveURL(BILLING_PAGE);
    await expect(upgrade).toBeVisible();
    await expect(upgrade).toHaveCount(0, { timeout: 30_000 });
    expect(answers).toBeGreaterThan(1);
    await page.unroute(offers);

    // Webhook, billing's outbox, the broker, the entitlement service: the plan and its limit.
    await expectPlan(page, 'Team');
    await expect(page.getByTestId('tenant-usage-members')).toHaveText('1 of 10');
    await expect(page.getByTestId('billing-subscription')).toContainText('Subscribed to Team');
    await expect(page.getByTestId('billing-status')).toHaveText('Active');
    await expect(page.getByTestId('billing-renewal')).toContainText('Renews on');
    await expect(page.getByRole('button', { name: /^Buy / })).toHaveCount(0);
    const offer = await page.request.get(`/api/tenants/${EAST.slug}/billing/upgrade`);
    expect(await offer.json()).toEqual({ available: false });
    const answered = page.waitForResponse(/\/billing\/upgrade$/);
    await page.reload();
    await answered;
    await expect(upgrade).toHaveCount(0);

    // Ending it is in the settings' danger zone (docs/adr/0050), and asks first. The safe answer has
    // the focus; it and Escape change nothing.
    await page.getByRole('link', { name: 'End the subscription' }).click();
    const end = page.getByRole('button', { name: 'End subscription' });
    const dialog = page.getByRole('alertdialog', { name: 'End the subscription?' });
    await expect(end).toBeVisible();
    // The card and the dialog, light and dark, on a phone too, in the longer language.
    const phone = { width: 360, height: 740 };
    const desktop = page.viewportSize() ?? phone;
    await pickLanguage(page, 'Language', 'Deutsch');
    const endInGerman = page.getByRole('button', { name: 'Abonnement beenden' });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      for (const size of [desktop, phone]) {
        await page.setViewportSize(size);
        await expect(endInGerman).toBeVisible();
        await expectAccessible(page);
        await endInGerman.click();
        await expect(page.getByRole('alertdialog')).toBeVisible();
        await expectAccessible(page);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
      }
    }
    await page.emulateMedia({ colorScheme: null });
    await page.setViewportSize(desktop);
    await pickLanguage(page, 'Sprache', 'English');
    for (const leave of ['Enter', 'Escape']) {
      await end.click();
      await expect(dialog).toContainText(EAST.name);
      await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused();
      if (leave === 'Enter') {
        // The page behind does not scroll: Radix's style element has the policy's nonce.
        await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');
        await expectAccessible(page);
      }
      await page.keyboard.press(leave);
      await expect(dialog).toHaveCount(0);
      await expect(end).toBeFocused();
    }
    await page.reload();
    await expect(page.getByTestId('subscription-ending')).toHaveCount(0);
    await end.click();
    await dialog.getByRole('button', { name: 'End subscription' }).click();
    await expect(toast(page, 'success').filter({ hasText: 'ends at the end' })).toBeVisible();
    await expect(page.getByTestId('subscription-ending')).toContainText('ends on');
    await expect(end).toHaveCount(0);
    expect(violations).toEqual([]);

    // The plan stays until the period ends; resuming keeps it renewing.
    await page.getByRole('banner').getByRole('link', { name: 'Back' }).click();
    await sidebar(page).getByRole('link', { name: 'Billing' }).click();
    await expect(page.getByTestId('billing-renewal')).toContainText('Ends on');
    await expect(page.getByTestId('tenant-plan')).toHaveText('Team');
    await page.getByRole('button', { name: 'Keep renewing' }).click();
    await expect(toast(page, 'success').filter({ hasText: 'renews again' })).toBeVisible();
    await expect(page.getByTestId('billing-renewal')).toContainText('Renews on');

    // The activity names alice for both, and the provider for the purchase (docs/adr/0066).
    await page.goto(`/t/${EAST.slug}/activity`);
    const changes = page
      .getByTestId('tenant-activity')
      .locator('li[data-event-type="billing.subscription.changed.v1"]');
    await expect(async () => {
      await page.reload();
      await expect(changes.nth(0)).toContainText('Alice Example resumed the subscription.', {
        timeout: 1000,
      });
      const now = { timeout: 100 };
      await expect(changes.nth(1)).toContainText('Alice Example cancelled the subscription.', now);
      await expect(changes.nth(2)).toContainText('reported that the subscription is active.', now);
    }).toPass({ timeout: 30_000 });
    await page.goto(`/t/${EAST.slug}/billing`);

    // Ending it at once in the portal puts the tenant back on the default plan.
    expect(await endSubscriptionIfAny(page)).toBe(true);
    await expectPlan(page, 'Free');
    await expect(page.getByTestId('tenant-usage-members')).toHaveText('1 of 3');
  } finally {
    // Also when a step above failed: later runs start without a subscription.
    await page.goto(`/t/${EAST.slug}/billing`);
    await endSubscriptionIfAny(page);
  }
});

test('the billing routes refuse requests from another site, out of shape, or for other tenants', async ({
  page,
  request,
  baseURL,
}) => {
  await signInAs(page, 'alice', `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  const pages = `/api/tenants/${NORTH.slug}/billing/hosted-pages`;
  const renewal = `/api/tenants/${NORTH.slug}/billing/subscription`;
  const json = { origin: String(baseURL), 'content-type': 'application/json' };
  const checkout = JSON.stringify({ page: 'checkout', plan: 'team' });

  const foreign = await page.request.post(pages, {
    headers: { ...json, origin: 'http://evil.example.test' },
    data: checkout,
  });
  expect(foreign.status()).toBe(403);
  // The page to come back to is never the browser's to choose.
  const elsewhere = await page.request.post(pages, {
    headers: json,
    data: JSON.stringify({ page: 'portal', returnPath: '/t/e2e-west' }),
  });
  expect(elsewhere.status()).toBe(422);
  const notABoolean = await page.request.put(renewal, {
    headers: json,
    data: JSON.stringify({ cancelAtPeriodEnd: 'yes' }),
  });
  expect(notABoolean.status()).toBe(422);
  // Nothing to cancel: North never subscribed.
  const nothing = await page.request.put(renewal, {
    headers: json,
    data: JSON.stringify({ cancelAtPeriodEnd: true }),
  });
  expect(nothing.status()).toBe(409);
  // A tenant alice is no member of is not found.
  const other = await page.request.post(`/api/tenants/${WEST.slug}/billing/hosted-pages`, {
    headers: json,
    data: checkout,
  });
  expect(other.status()).toBe(404);
  const offer = (slug: string): string => `/api/tenants/${slug}/billing/upgrade`;
  expect((await page.request.get(offer(WEST.slug))).status()).toBe(404);
  expect((await request.get(offer(NORTH.slug))).status()).toBe(401);
  // Without a session: 401.
  const anonymous = await request.post(pages, { headers: json, data: checkout });
  expect(anonymous.status()).toBe(401);
  // The same for the route that ends a subscription.
  const ending = { cancelAtPeriodEnd: true };
  const end = (from: typeof request, url: string, headers: Record<string, string>) =>
    from.put(url, { headers, data: JSON.stringify(ending) });
  const evil = { ...json, origin: 'http://evil.example.test' };
  expect((await end(page.request, renewal, evil)).status()).toBe(403);
  const west = `/api/tenants/${WEST.slug}/billing/subscription`;
  expect((await end(page.request, west, json)).status()).toBe(404);
  expect((await end(request, renewal, json)).status()).toBe(401);
});
