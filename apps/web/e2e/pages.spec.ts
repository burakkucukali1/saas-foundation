import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { named, NORTH, signInAs, signInAsAlice, TWO_FACTOR_USER, unique } from './support.ts';

// What the app's pages have in common (docs/adr/0054), measured in the browser, and axe on the pages
// and questions no other spec opens: a user without a workspace, an invitation, deleting a role.

/** A well-formed token that opens nothing. */
const INVITATION = `/invitations/accept?token=${'a'.repeat(43)}`;

async function expectAccessible(page: Page, what: string): Promise<void> {
  // Nothing fades any more: half-faded text would fail the contrast check.
  await page.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
  });
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map((each) => `${each.id}: ${each.help}`),
    what,
  ).toEqual([]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    `${what}: wider than the window`,
  ).toBeLessThan(1);
}

/** The looks that must not differ from page to page. */
async function looks(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(() => {
    const each = (selector: string, look: (style: CSSStyleDeclaration) => string): string[] => [
      ...new Set(
        [...document.querySelectorAll(selector)].map((element) => look(getComputedStyle(element))),
      ),
    ];
    return {
      title: each('main h1', (style) => `${style.fontSize} ${style.fontWeight}`),
      cardTitle: each('main [data-slot=card-title]', (s) => `${s.fontSize} ${s.fontWeight}`),
      card: each(
        'main [data-slot=card]',
        (s) => `${s.borderTopLeftRadius} ${s.borderTopWidth} ${s.borderTopColor}`,
      ),
      field: each(
        'main [data-slot=input], main [data-slot=field] [data-slot=native-select]',
        (s) => `${s.height} ${s.borderTopLeftRadius} ${s.borderTopColor}`,
      ),
      ...Object.fromEntries(
        // By variant and size, not by slot: a button that opens a dialog has the trigger's slot.
        ['default', 'sm'].map((size) => [
          `button ${size}`,
          each(`main [data-variant][data-size=${size}]:not([data-variant=link])`, (s) => s.height),
        ]),
      ),
    };
  });
}

test('every page has one title, and its cards, fields and buttons look like the others’', async ({
  page,
}) => {
  await signInAsAlice(page, '/app');
  const seen: Record<string, Set<string>> = {};
  const tenant = `/t/${NORTH.slug}`;
  for (const path of [
    '/app',
    tenant,
    `${tenant}/projects`,
    `${tenant}/billing`,
    ...['members', 'roles', 'activity'].map((name) => `${tenant}/${name}`),
    ...['general', 'profile', 'security', 'danger-zone'].map(
      (section) => `${tenant}/settings/${section}`,
    ),
    '/account',
    ...['general', 'security', 'danger-zone'].map((section) => `/account/${section}`),
    INVITATION,
  ]) {
    await page.goto(path);
    await expect(page.locator('main h1'), path).toHaveCount(1);
    await expect(page.locator('main [data-slot=card]').first(), path).toBeVisible();
    for (const [part, values] of Object.entries(await looks(page))) {
      for (const value of values) (seen[part] ??= new Set()).add(value);
    }
  }
  for (const part of ['title', 'cardTitle', 'card', 'field', 'button default', 'button sm']) {
    expect([...(seen[part] ?? [])], part).toHaveLength(1);
  }
  // The pages without a card.
  for (const path of ['/invitations/accept', `${tenant}/no-such-page`]) {
    await page.goto(path);
    await expect(page.locator('main h1'), path).toHaveCount(1);
    expect((await looks(page))['title'], path).toEqual([...(seen['title'] ?? [])]);
  }
});

/** The page is in the mode it was asked for: dark on light text, or the other way round. */
async function expectMode(page: Page, mode: 'light' | 'dark'): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        // One pixel of a canvas turns any colour notation into numbers.
        const context = document.createElement('canvas').getContext('2d');
        if (context === null) return 'no canvas';
        context.fillStyle = getComputedStyle(document.body).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return (context.getImageData(0, 0, 1, 1).data[0] ?? 0) > 127 ? 'light' : 'dark';
      }),
    )
    .toBe(mode);
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`a new user's home, an invitation and the question before a role goes pass axe and fit a phone, in ${colorScheme} mode`, async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.emulateMedia({ colorScheme });
    await signInAs(page, TWO_FACTOR_USER, '/app');
    await expect(page.getByTestId('create-tenant')).toBeVisible();
    await expectMode(page, colorScheme);
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 740 });
      await expectAccessible(page, `new home, ${String(width)}`);
    }
    await page.goto(INVITATION);
    await expect(page.getByRole('button', { name: 'Accept invitation' })).toBeVisible();
    await expectAccessible(page, 'invitation');

    const context = await browser.newContext({ baseURL: String(baseURL), colorScheme });
    const alice = await context.newPage();
    await signInAsAlice(alice, `/t/${NORTH.slug}`);
    await expect(alice.getByTestId('tenant-name')).toHaveText(NORTH.name);
    const name = unique('question');
    const created = await alice.request.post(`/api/tenants/${NORTH.slug}/roles`, {
      headers: { origin: String(baseURL) },
      data: { names: named(name), permissions: ['access.roles.read'] },
    });
    expect(created.status()).toBe(201);
    const { id } = (await created.json()) as { id: string };
    try {
      await alice.setViewportSize({ width: 360, height: 740 });
      await alice.goto(`/t/${NORTH.slug}/roles`);
      await expectMode(alice, colorScheme);
      // React has attached its handlers.
      await expect(alice.getByTestId('header-user')).toHaveAttribute('data-ready', 'true');
      await alice.getByRole('button', { name: `Delete role ${name}` }).click();
      await expect(alice.getByRole('alertdialog')).toBeVisible();
      await expectAccessible(alice, 'question');
    } finally {
      await alice.request.delete(`/api/tenants/${NORTH.slug}/roles/${id}`, {
        headers: { origin: String(baseURL) },
      });
      await context.close();
    }
  });
}
