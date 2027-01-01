import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { z } from 'zod';

// Shared by the end-to-end specs. `pnpm web:e2e` provisions the tenants first
// (tooling/scripts/src/web/e2e-fixtures.ts): alice owns North, South and East, bob owns West. East
// is the billing test's: no other test reads or changes its plan.

export const password = process.env['E2E_USER_PASSWORD'] ?? '';
export const NORTH = { slug: 'e2e-north', name: 'North (e2e)' };
export const SOUTH = { slug: 'e2e-south', name: 'South (e2e)' };
export const WEST = { slug: 'e2e-west', name: 'West (e2e)' };
export const EAST = { slug: 'e2e-east', name: 'East (e2e)' };

/**
 * A fictional user `pnpm web:e2e` makes in the local realm for each run (e2e-fixtures.ts), with a
 * verified address and no tenant, so a tenant of one's own can be made every run (docs/adr/0039).
 */
export const SIGNUP_USER = process.env['E2E_SIGNUP_USER'] ?? '';

/** Another one, whose password a test changes (docs/adr/0050): no other test signs in as them. */
export const PASSWORD_USER = process.env['E2E_PASSWORD_USER'] ?? '';

/**
 * And one who sets up two-factor authentication (docs/adr/0053). They never have a workspace, so
 * pages.spec.ts, which runs before, opens a new user's home as them and changes nothing.
 */
export const TWO_FACTOR_USER = process.env['E2E_TWO_FACTOR_USER'] ?? '';

/** Signs in as one of the fictional users of the local realm, on the way to `path`. */
export async function signInAs(page: Page, user: string, path: string): Promise<void> {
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

/**
 * The header's language button (docs/adr/0044), once React has attached its handlers. Its name is
 * the word for "language" in the page's language and the current language's name.
 */
export async function languageButton(page: Page, word: string): Promise<Locator> {
  const button = page.getByRole('banner').getByRole('button', { name: `${word}:` });
  await expect(button).toHaveAttribute('data-ready', 'true');
  return button;
}

/** Picks a language from the header's menu with the pointer, as a viewer does. */
export async function pickLanguage(page: Page, word: string, language: string): Promise<void> {
  await (await languageButton(page, word)).click();
  const menu = page.getByRole('menu', { name: `${word}:` });
  await menu.getByRole('menuitemradio', { name: language }).click();
}

/** Waits until nothing moves or fades: half faded in, a text has less contrast than it will have. */
export async function still(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
  });
}

/** The signed-in app's sidebar (docs/adr/0051): the column of a wide window. */
export function sidebar(page: Page): Locator {
  return page.locator('#app-sidebar');
}

/** Opens the roles page of the workspace shown, from the sidebar (docs/adr/0058). */
export async function openRoles(page: Page): Promise<void> {
  await sidebar(page).getByRole('link', { name: 'Roles' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeVisible();
}

/** The toasts on the page, by their kind (docs/adr/0049). */
export function toast(page: Page, kind: 'success' | 'warning' | 'error'): Locator {
  return page.locator(`[data-sonner-toast][data-type="${kind}"]`);
}

const REPO_ROOT = path.join(import.meta.dirname, '..', '..', '..');

/** The e2e tenants' ids by slug, which `pnpm web:e2e` learns when it provisions them. */
const tenantIds = z
  .record(z.string(), z.uuid())
  .parse(JSON.parse(process.env['E2E_TENANT_IDS'] ?? '{}'));

function tenantId(slug: string): string {
  const id = tenantIds[slug];
  if (id === undefined) throw new Error(`E2E_TENANT_IDS lacks ${slug} (run with pnpm web:e2e)`);
  return id;
}

/**
 * As an operator does: puts the tenant on a plan with `pnpm cli plan change` (docs/adr/0038), as the
 * operator's own client, so the change is audited.
 */
export function assignPlan(slug: string, plan: string): void {
  const result = spawnSync(
    process.execPath,
    [
      'tooling/scripts/src/operator/cli.ts',
      'plan',
      'change',
      '--tenant',
      tenantId(slug),
      '--plan',
      plan,
    ],
    // Only what Node needs: the operator reads its own secret, and gets none of the tests'.
    {
      cwd: REPO_ROOT,
      env: {
        NODE_ENV: 'test',
        ...Object.fromEntries(
          ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP'].flatMap((name) => {
            const value = process.env[name];
            return value === undefined ? [] : [[name, value]];
          }),
        ),
      },
      encoding: 'utf8',
    },
  );
  expect(result.status, result.stderr).toBe(0);
}

/** A role's names, the same in every language, as the API takes them (docs/adr/0060). */
export const named = (name: string): Record<'en' | 'de' | 'tr', string> => ({
  en: name,
  de: name,
  tr: name,
});

/** The role form's name fields, by the language's own name; each is on a tab of its own. */
export async function roleNameField(form: Locator, language: string): Promise<Locator> {
  // React has attached its handlers.
  await expect(form.page().getByTestId('header-user')).toHaveAttribute('data-ready', 'true');
  await form.getByRole('tab', { name: language }).click();
  return form.getByLabel(`Name (${language})`);
}

/** Fills the role form with one name for every language, as its buttons do it. */
export async function fillRoleName(form: Locator, name: string): Promise<void> {
  await (await roleNameField(form, 'English')).fill(name);
  for (const language of ['Deutsch', 'Türkçe']) {
    const field = await roleNameField(form, language);
    await form.getByRole('button', { name: 'Use the same as English' }).click();
    await expect(field).toHaveValue(name);
  }
}

/** Makes a role on the roles page, allowing these permissions, by their English names. */
export async function createRole(
  page: Page,
  name: string,
  permissions: readonly string[],
): Promise<void> {
  const form = page.getByRole('form', { name: 'New role' });
  await fillRoleName(form, name);
  for (const permission of permissions) await permissionBox(form, permission).check();
  await form.getByRole('button', { name: 'Create role' }).click();
  await expect(page.getByTestId('tenant-roles')).toContainText(name);
}

/** A permission's checkbox in the role form, by its English name. */
export function permissionBox(form: Locator, label: string): Locator {
  return form.getByRole('checkbox', { name: label, exact: true });
}

/** Deletes a workspace's role as a user does: the button, then the question. */
export async function deleteRole(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: `Delete role ${name}` }).click();
  await page
    .getByRole('alertdialog', { name: `Delete the role ${name}?` })
    .getByRole('button', { name: 'Delete role' })
    .click();
}

/** A role name nobody else uses, so runs against the same local data stay apart. */
export const unique = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
