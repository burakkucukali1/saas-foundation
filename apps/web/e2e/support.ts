import { expect, type Page } from '@playwright/test';

// Shared by the end-to-end specs. `pnpm web:e2e` provisions the tenants first
// (tooling/scripts/src/web/e2e-fixtures.ts): alice owns North and South, bob owns West.

export const password = process.env['E2E_USER_PASSWORD'] ?? '';
export const NORTH = { slug: 'e2e-north', name: 'North (e2e)' };
export const SOUTH = { slug: 'e2e-south', name: 'South (e2e)' };
export const WEST = { slug: 'e2e-west', name: 'West (e2e)' };

/** Signs in as one of the fictional users of the local realm, on the way to `path`. */
export async function signInAs(page: Page, user: 'alice' | 'bob', path: string): Promise<void> {
  expect(password, 'E2E_USER_PASSWORD (run with pnpm web:e2e)').not.toBe('');
  await page.goto(path);
  await expect(page.locator('#kc-form-login')).toBeVisible();
  await page.locator('#username').fill(user);
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
}

export async function signInAsAlice(page: Page, path: string): Promise<void> {
  await signInAs(page, 'alice', path);
}

/** A role name nobody else uses, so runs against the same local data stay apart. */
export const unique = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
