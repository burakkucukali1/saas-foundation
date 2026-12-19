import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { listMailpit } from '@workspace/testing';
import { z } from 'zod';
import { NORTH, signInAs, WEST } from './support.ts';

// Notifications through the whole stack: bob asks for his tenant's notifications by email on the
// page; an operator changes the tenant's plan (tooling's e2e operator, which runs the entitlement
// service's CLI with a password the tests never see); the entitlement
// service publishes the change, the notification service stores it and emails bob through Mailpit
// (docs/adr/0019, 0021). West is bob's tenant, which no other test reads a plan of.

const MAILPIT = process.env['E2E_MAILPIT_URL'] ?? '';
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

/** As an operator would: puts the tenant on a plan (tooling/scripts/src/web/e2e-operator.ts). */
function assignPlan(slug: string, plan: string): void {
  const result = spawnSync(
    process.execPath,
    [
      'tooling/scripts/src/web/e2e-operator.ts',
      'plan',
      'assign',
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

/** The ids of the emails Mailpit caught for an address with a subject. */
async function mailsTo(address: string, subject: string): Promise<string[]> {
  return (await listMailpit(MAILPIT))
    .filter((mail) => mail.subject === subject && mail.to.includes(address))
    .map((mail) => mail.id);
}

async function emailSwitch(page: Page): Promise<'on' | 'off'> {
  const state = page.getByTestId('email-subscription').locator('[data-subscribed]');
  await expect(state).toBeVisible();
  return (await state.getAttribute('data-subscribed')) === 'true' ? 'on' : 'off';
}

test('bob gets his tenant’s plan change on the page and by email, once he asked for it', async ({
  page,
  baseURL,
}) => {
  expect(MAILPIT, 'E2E_MAILPIT_URL (run with pnpm web:e2e)').not.toBe('');
  await signInAs(page, 'bob', `/t/${WEST.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(WEST.name);
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();

  // From a known state: no emails, then ask for them.
  if ((await emailSwitch(page)) === 'on') {
    await page.getByRole('button', { name: 'Stop the emails' }).click();
    await expect(page.getByText('You do not get these notifications by email.')).toBeVisible();
  }
  try {
    await page.getByRole('button', { name: 'Email me these notifications' }).click();
    // The address is bob's verified one, from his account; the page never asked for it.
    await expect(
      page.getByText('You get these notifications by email at bob@example.test.'),
    ).toBeVisible();

    // Whatever plan West is on, move it to another one.
    const current = (await page.getByTestId('tenant-plan').textContent())?.trim().toLowerCase();
    const next = current === 'standard' ? 'free' : 'standard';
    const expectedSubject = `${WEST.name}: plan changed to ${next}`;
    const before = new Set(await mailsTo('bob@example.test', expectedSubject));
    assignPlan(WEST.slug, next);

    // The email arrives: outbox, broker, notification service, dispatcher, Mailpit. A new one, by id:
    // an earlier run may have left one with the same subject.
    await expect
      .poll(
        async () =>
          (await mailsTo('bob@example.test', expectedSubject)).filter((id) => !before.has(id))
            .length,
        { timeout: 30_000 },
      )
      .toBe(1);

    // And the page lists it.
    await expect
      .poll(
        async () => {
          await page.reload();
          return page.getByTestId('tenant-notifications').locator('li').first().textContent();
        },
        { timeout: 15_000 },
      )
      .toContain(`The plan changed from ${current ?? ''} to ${next}.`);

    // Leave as found: no emails.
    await page.getByRole('button', { name: 'Stop the emails' }).click();
    await expect(page.getByText('You do not get these notifications by email.')).toBeVisible();
  } finally {
    // Also when a step above failed: later runs start without bob's subscription.
    const ended = await page.request.delete(`/api/tenants/${WEST.slug}/email-subscription`, {
      headers: { origin: String(baseURL) },
    });
    expect(ended.status()).toBe(204);
  }
});

test('the email subscription refuses requests from another site, as a form, or out of shape', async ({
  page,
  request,
  baseURL,
}) => {
  await signInAs(page, 'bob', `/t/${WEST.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(WEST.name);
  const url = `/api/tenants/${WEST.slug}/email-subscription`;
  const json = { origin: String(baseURL), 'content-type': 'application/json' };
  // From a known state, whatever ran before: bob is not subscribed.
  expect((await page.request.delete(url, { headers: { origin: String(baseURL) } })).status()).toBe(
    204,
  );
  const foreign = await page.request.put(url, {
    headers: { ...json, origin: 'http://evil.example.test' },
    data: JSON.stringify({ locale: 'en' }),
  });
  expect(foreign.status()).toBe(403);
  const form = await page.request.put(url, {
    headers: { ...json, 'content-type': 'application/x-www-form-urlencoded' },
    data: 'locale=en',
  });
  expect(form.status()).toBe(403);
  // The address is never the browser's to choose: a body with one is refused.
  const withAddress = await page.request.put(url, {
    headers: json,
    data: JSON.stringify({ locale: 'en', address: 'mallory@example.test' }),
  });
  expect(withAddress.status()).toBe(422);
  const unknownLanguage = await page.request.put(url, {
    headers: json,
    data: JSON.stringify({ locale: 'fr' }),
  });
  expect(unknownLanguage.status()).toBe(422);
  // A tenant that does not exist, or that bob is no member of, is not found.
  for (const slug of ['e2e-nowhere', NORTH.slug]) {
    const elsewhere = await page.request.put(`/api/tenants/${slug}/email-subscription`, {
      headers: json,
      data: JSON.stringify({ locale: 'en' }),
    });
    expect(elsewhere.status(), slug).toBe(404);
    const elsewhereDelete = await page.request.delete(`/api/tenants/${slug}/email-subscription`, {
      headers: { origin: String(baseURL) },
    });
    expect(elsewhereDelete.status(), slug).toBe(404);
  }
  // A body over the size limit is refused before it is read.
  const oversized = await page.request.put(url, {
    headers: json,
    data: JSON.stringify({ locale: 'en', padding: 'x'.repeat(64 * 1024) }),
  });
  expect(oversized.status()).toBe(413);
  // Without a session: 401, for both methods.
  const anonymous = await request.put(url, {
    headers: json,
    data: JSON.stringify({ locale: 'en' }),
  });
  expect(anonymous.status()).toBe(401);
  expect((await request.delete(url, { headers: { origin: String(baseURL) } })).status()).toBe(401);
  // A DELETE needs our Origin.
  const foreignDelete = await page.request.delete(url, {
    headers: { origin: 'http://evil.example.test' },
  });
  expect(foreignDelete.status()).toBe(403);
  expect((await page.request.delete(url)).status()).toBe(403);
  // Nothing above subscribed bob.
  await page.reload();
  await expect(page.getByTestId('email-subscription').locator('[data-subscribed]')).toHaveAttribute(
    'data-subscribed',
    'false',
  );
});
