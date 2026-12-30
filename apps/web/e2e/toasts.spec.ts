import AxeBuilder from '@axe-core/playwright';
import { readTokens } from '@workspace/design-tokens';
import { expect, test, type Page } from '@playwright/test';
import { languageButton, NORTH, pickLanguage, signInAsAlice, toast } from './support.ts';

// Toasts (docs/adr/0049) in the browser, under the production Content-Security-Policy: they close by
// themselves, by their button and by the keyboard; they follow the language and the mode; they fit a
// phone. The email switch of the tenant's settings is the action. Its answers are given here, so no
// test changes North's data, and a failure needs no broken service.

const tokens = readTokens();

/** `#1d4ed8` as the browser reports a computed colour: `rgb(29, 78, 216)`. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
}

const SUBSCRIPTION = `**/api/tenants/${NORTH.slug}/email-subscription`;

/** Answers the switch's requests with a status and, of a failure, a problem. */
async function answer(page: Page, status: number, code?: string): Promise<void> {
  await page.unroute(SUBSCRIPTION);
  await page.route(SUBSCRIPTION, (route) =>
    route.fulfill(
      status === 200
        ? { status, json: { subscribed: true, address: 'alice@example.test' } }
        : {
            status,
            contentType: 'application/problem+json',
            body: JSON.stringify({ title: 'Fictional', status, code }),
          },
    ),
  );
}

/**
 * Signs alice in on the page with the switch, which stands off. The page is loaded and its buttons work
 * before a test gives answers of its own: an answer set up while the login still leads here can miss
 * the new page, and the press would reach the service.
 */
async function openSwitch(page: Page): Promise<void> {
  await signInAsAlice(page, `/t/${NORTH.slug}/settings/general`);
  await languageButton(page, 'Language');
  const off = await page.request.delete(`/api/tenants/${NORTH.slug}/email-subscription`, {
    headers: { origin: new URL(page.url()).origin },
  });
  expect(off.status()).toBe(204);
  await page.reload();
  await languageButton(page, 'Language');
  await expect(
    page.getByTestId('email-subscription').locator('[data-subscribed="false"]'),
  ).toBeVisible();
}

/** Presses the switch, whichever way it stands. */
async function press(page: Page): Promise<void> {
  await page.getByTestId('email-subscription').getByRole('button').click();
}

/** The messages of the page's Content-Security-Policy violations. */
function watchViolations(page: Page): string[] {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text());
  });
  return violations;
}

test('a toast closes by itself, by its button and by the keyboard, and breaks no policy', async ({
  page,
}) => {
  const violations = watchViolations(page);
  await openSwitch(page);
  await answer(page, 403);
  await press(page);
  const error = toast(page, 'error');
  await expect(error).toHaveText('The choice could not be saved. Your role does not allow it.');
  // Sonner's own stylesheet applied: the policy allows it by its hash.
  await expect(page.locator('[data-sonner-toaster]')).toHaveCSS('position', 'fixed');
  await error.getByRole('button', { name: 'Close message' }).click();
  await expect(error).toHaveCount(0);

  // By itself after six seconds, not while the pointer is on it. The page's clock is moved on.
  await page.clock.install();
  await press(page);
  await expect(error).toBeVisible();
  await page.clock.fastForward(4_000);
  await expect(error).toBeVisible();
  await error.hover();
  await page.clock.fastForward(60_000);
  await expect(error).toBeVisible();
  await page.mouse.move(0, 0);
  await page.clock.fastForward(6_100);
  await expect(error).toHaveCount(0);

  // Alt+T, which the region's name says, moves the focus to the messages, and they wait.
  await press(page);
  await expect(error).toBeVisible();
  await page.keyboard.press('Alt+t');
  const messages = page.getByRole('region', { name: 'Messages (Alt+T)' });
  await expect(messages.getByRole('list')).toBeFocused();
  await page.clock.fastForward(60_000);
  await expect(error).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(error).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(error.getByRole('button', { name: 'Close message' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(error).toHaveCount(0);
  expect(violations).toEqual([]);
});

test('the toast says why an action failed: a limit as a warning, no connection, too many requests', async ({
  page,
}) => {
  await openSwitch(page);
  await answer(page, 409, 'plan-limit');
  await press(page);
  await expect(toast(page, 'warning')).toContainText('The plan’s limit is reached.');
  await expect(toast(page, 'error')).toHaveCount(0);

  await answer(page, 429);
  await press(page);
  await expect(toast(page, 'error').filter({ hasText: 'Too many requests.' })).toHaveCount(1);

  await page.unroute(SUBSCRIPTION);
  await page.route(SUBSCRIPTION, (route) => route.abort());
  await press(page);
  await expect(toast(page, 'error').filter({ hasText: 'There is no connection.' })).toHaveCount(1);
});

for (const mode of ['light', 'dark'] as const) {
  test.describe(`in ${mode} mode`, () => {
    test.use({ colorScheme: mode });

    test('a toast takes the theme’s colours, passes axe, and fits a phone in German', async ({
      page,
    }) => {
      await openSwitch(page);
      await pickLanguage(page, 'Language', 'Deutsch');
      await expect(page.locator('html')).toHaveAttribute('lang', 'de');
      await languageButton(page, 'Sprache');
      await page.setViewportSize({ width: 360, height: 740 });
      await answer(page, 200);
      await press(page);
      const success = toast(page, 'success');
      await expect(success).toHaveText('Sie erhalten diese Benachrichtigungen jetzt per E-Mail.');
      await expect(success.getByRole('button', { name: 'Meldung schließen' })).toBeVisible();
      await expect(success).toHaveCSS('opacity', '1');
      const colors = mode === 'dark' ? tokens.colorDark : tokens.color;
      await expect(success).toHaveCSS('background-color', rgb(colors.popover));
      await expect(success).toHaveCSS('color', rgb(colors['popover-foreground']));
      await expect(success.locator('[data-icon] svg')).toHaveCSS('color', rgb(colors.success));
      // Inside the window, and no sideways scroll. Polled: the toast slides in.
      await expect(success).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );
      await success.hover();
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations.map((each) => `${each.id}: ${each.help}`)).toEqual([]);
    });
  });
}
