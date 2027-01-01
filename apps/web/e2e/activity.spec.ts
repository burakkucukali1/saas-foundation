import { expect, test } from '@playwright/test';
import { named, NORTH, signInAsAlice, SOUTH, unique } from './support.ts';

const ALICE = 'Alice Example';
const activityOf = (slug: string): string => `/t/${slug}/settings/activity`;

// The audit trail through the whole stack (docs/adr/0020): a role created and deleted through the
// web app makes the access service publish access.role.changed.v2 (docs/adr/0036); the audit service
// consumes it from the broker and records it; the activity page reads it back from the audit service.

test("creating and deleting a role show up in the tenant's activity, recorded by the audit service", async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, activityOf(NORTH.slug));
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible();

  const headers = { origin: String(baseURL) };
  const name = unique('audited');
  const created = await page.request.post(`/api/tenants/${NORTH.slug}/roles`, {
    headers: { ...headers, 'content-type': 'application/json' },
    data: JSON.stringify({ names: named(name), permissions: ['access.roles.read'] }),
  });
  expect(created.status()).toBe(201);
  const { id: roleId } = (await created.json()) as { id: string };
  const removed = await page.request.delete(`/api/tenants/${NORTH.slug}/roles/${roleId}`, {
    headers,
  });
  expect(removed.status()).toBe(204);

  // Eventually consistent: outbox, broker and consumer take a moment. The page is rendered on the
  // server, so each try loads it again.
  // Two records by the role's name: its creation and its deletion. The role's id is not shown.
  const records = page
    .getByTestId('tenant-activity')
    .locator('li[data-event-type="access.role.changed.v2"]', { hasText: name });
  await expect(async () => {
    await page.reload();
    await expect(records).toHaveCount(2, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  // Newest first: who did it, what, how long ago, and when.
  await expect(records.nth(0)).toContainText(`${ALICE} deleted the role ${name}.`);
  await expect(records.nth(1)).toContainText(`${ALICE} created the role ${name}.`);
  await expect(records.nth(0)).toContainText(
    /(now|seconds? ago|minutes? ago) · [A-Z][a-z]{2} \d.* UTC/,
  );
  await expect(records.nth(0).locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  const all = page.getByTestId('tenant-activity').getByRole('listitem');
  expect(await all.count()).toBeLessThanOrEqual(10);
  // No code of an event, a permission or a person anywhere.
  await expect(page.getByTestId('tenant-activity')).not.toContainText(
    /\.v\d|access\.|tenancy\.|[0-9a-f]{8}-[0-9a-f]{4}-/,
  );
  // Version 1 is acknowledged, not recorded: each change is recorded once.
  await expect(
    page.getByTestId('tenant-activity').locator('li[data-event-type="access.role.changed.v1"]'),
  ).toHaveCount(0);

  // The sentences change with the language.
  const setLocale = (locale: string) =>
    page.request.post('/preferences/locale', { headers, form: { locale, returnTo: '/' } });
  for (const [locale, sentence] of [
    ['de', `${ALICE} hat die Rolle ${name} gelöscht.`],
    ['tr', `${ALICE}, ${name} rolünü sildi.`],
    ['en', `${ALICE} deleted the role ${name}.`],
  ] as const) {
    expect((await setLocale(locale)).ok()).toBe(true);
    await page.reload();
    await expect(records.nth(0)).toContainText(sentence);
  }

  // The record is North's: South's activity does not have it.
  await page.getByLabel('Switch workspace').selectOption(SOUTH.slug);
  await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
  await page.goto(activityOf(SOUTH.slug));
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible();
  // The panel answered (records or none), so the record's absence is not a failed load.
  await expect(page.getByText('The activity could not be loaded.')).toHaveCount(0);
  await expect(
    page.getByTestId('tenant-activity').or(page.getByText('Nothing has happened yet.')),
  ).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(0);
});
