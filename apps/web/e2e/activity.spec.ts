import { expect, test } from '@playwright/test';
import { NORTH, signInAsAlice, SOUTH, unique } from './support.ts';

// The audit trail through the whole stack (docs/adr/0020): a role deleted through the web app makes
// the access service publish access.role.changed.v1; the audit service consumes it from the broker
// and records it; the tenant page reads it back from the audit service.

test("deleting a role shows up in the tenant's activity, recorded by the audit service", async ({
  page,
  baseURL,
}) => {
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();

  const headers = { origin: String(baseURL) };
  const created = await page.request.post(`/api/tenants/${NORTH.slug}/roles`, {
    headers: { ...headers, 'content-type': 'application/json' },
    data: JSON.stringify({ name: unique('audited'), permissions: ['access.roles.read'] }),
  });
  expect(created.status()).toBe(201);
  const { id: roleId } = (await created.json()) as { id: string };
  const removed = await page.request.delete(`/api/tenants/${NORTH.slug}/roles/${roleId}`, {
    headers,
  });
  expect(removed.status()).toBe(204);

  // Eventually consistent: outbox, broker and consumer take a moment. The page is rendered on the
  // server, so each try loads it again.
  const record = page
    .getByTestId('tenant-activity')
    .locator('li[data-event-type="access.role.changed.v1"]', { hasText: roleId });
  await expect(async () => {
    await page.reload();
    await expect(record).toHaveCount(1, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(record).toContainText('Role changed or deleted');

  // The record is North's: South's activity does not have it.
  await page.getByLabel('Tenant', { exact: true }).selectOption(SOUTH.slug);
  await expect(page.getByTestId('tenant-name')).toHaveText(SOUTH.name);
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
  // The panel answered (records or none), so the record's absence is not a failed load.
  await expect(page.getByText('The activity could not be loaded.')).toHaveCount(0);
  await expect(
    page.getByTestId('tenant-activity').or(page.getByText('Nothing recorded yet.')),
  ).toBeVisible();
  await expect(page.getByText(roleId)).toHaveCount(0);
});
