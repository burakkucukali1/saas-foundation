import { expect, test, type Page } from '@playwright/test';
import { listMailpit, readMailpit } from '@workspace/testing';
import { assignPlan, NORTH, signInAs, WEST } from './support.ts';

// Notifications through the whole stack: bob asks for his tenant's notifications by email on the
// page; an operator changes the tenant's plan (`pnpm cli plan change`, as the operator's own client,
// with a secret the tests never see, docs/adr/0038); the entitlement
// service publishes the change, the notification service stores it and emails bob through Mailpit
// (docs/adr/0019, 0021). West is bob's tenant, which no other test reads a plan of.

const MAILPIT = process.env['E2E_MAILPIT_URL'] ?? '';

/** The ids of the emails Mailpit caught for an address with a subject. */
async function mailsTo(address: string, subject: string): Promise<string[]> {
  return (await listMailpit(MAILPIT))
    .filter((mail) => mail.subject === subject && mail.to.includes(address))
    .map((mail) => mail.id);
}

/** Where bob chooses to get West's notifications by email (docs/adr/0050). */
const GENERAL = `/t/${WEST.slug}/settings/general`;

async function emailSwitch(page: Page): Promise<'on' | 'off'> {
  const state = page.getByTestId('email-subscription').locator('[data-subscribed]');
  await expect(state).toBeVisible();
  return (await state.getAttribute('data-subscribed')) === 'true' ? 'on' : 'off';
}

test('bob gets his tenant’s plan change on the page and by email, once he asked for it', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  expect(MAILPIT, 'E2E_MAILPIT_URL (run with pnpm web:e2e)').not.toBe('');
  await signInAs(page, 'bob', `/t/${WEST.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(WEST.name);
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();

  const current = (await page.getByTestId('tenant-plan').textContent())?.trim().toLowerCase();
  await page.getByRole('link', { name: 'Get them by email' }).click();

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
    await page.goto(`/t/${WEST.slug}`);
    await expect
      .poll(
        async () => {
          await page.reload();
          return page.getByTestId('tenant-notifications').locator('li').first().textContent();
        },
        { timeout: 15_000 },
      )
      .toContain(`The plan changed from ${current ?? ''} to ${next}.`);

    // The email's own ways to stop it, without a sign-in (docs/adr/0069): first the mail client's
    // one click, from another site and without a cookie, then the link and its button.
    const mail = (await readMailpit(MAILPIT)).findLast(
      (each) => each.subject === expectedSubject && each.to.includes('bob@example.test'),
    );
    expect(mail?.listUnsubscribe.post).toBe('List-Unsubscribe=One-Click');
    const oneClick = mail?.listUnsubscribe.header.slice(1, -1) ?? '';
    const link = /https?:\/\/\S+\/unsubscribe\?token=\S+/.exec(mail?.text ?? '')?.[0] ?? '';
    expect(oneClick.startsWith(`${String(baseURL)}/api/unsubscribe?token=`)).toBe(true);
    const context = await browser.newContext();
    try {
      // Opening either address stops nothing: a mail scanner does that.
      const reader = await context.newPage();
      await reader.goto(oneClick);
      expect(reader.url()).toBe(link);
      await expect(reader.locator('meta[name="referrer"]')).toHaveAttribute(
        'content',
        'same-origin',
      );
      await page.goto(GENERAL);
      expect(await emailSwitch(page)).toBe('on');
      const posted = await context.request.post(oneClick, {
        headers: { origin: 'https://mail.example.test' },
        form: { 'List-Unsubscribe': 'One-Click' },
      });
      expect(posted.status()).toBe(200);
      await page.reload();
      expect(await emailSwitch(page)).toBe('off');

      await page.getByRole('button', { name: 'Email me these notifications' }).click();
      await expect(
        page.getByText('You get these notifications by email at bob@example.test.'),
      ).toBeVisible();
      await reader.getByRole('button', { name: 'Stop the emails' }).click();
      await expect(reader.getByText('Done. You get no more of these emails.')).toBeVisible();
      await page.reload();
      expect(await emailSwitch(page)).toBe('off');
    } finally {
      await context.close();
    }
  } finally {
    // Also when a step above failed: later runs start without bob's subscription.
    const ended = await page.request.delete(`/api/tenants/${WEST.slug}/email-subscription`, {
      headers: { origin: String(baseURL) },
    });
    expect(ended.status()).toBe(204);
  }
});

test('an unsubscribe link that is not valid is refused, and says so in every language', async ({
  browser,
  request,
  baseURL,
}) => {
  for (const [locale, button, refusal] of [
    ['en', 'Stop the emails', 'This link is not valid or has expired.'],
    ['de', 'E-Mails abbestellen', 'Dieser Link ist ungültig oder abgelaufen.'],
    ['tr', 'E-postaları durdur', 'Bu bağlantı geçersiz veya süresi dolmuş.'],
  ] as const) {
    const context = await browser.newContext({ locale });
    try {
      const page = await context.newPage();
      await page.goto('/unsubscribe');
      await expect(page.locator('main h1')).toHaveCount(1);
      await expect(page.getByText(refusal)).toBeVisible();
      await expect(page.getByRole('button', { name: button })).toHaveCount(0);
      await page.goto('/unsubscribe?token=forged.token');
      await page.getByRole('button', { name: button }).click();
      await expect(page.getByText(refusal)).toBeVisible();
    } finally {
      await context.close();
    }
  }
  const api = `${String(baseURL)}/api/unsubscribe`;
  expect((await request.post(api)).status()).toBe(422);
  expect((await request.post(`${api}?token=forged.token`)).status()).toBe(422);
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
  await page.goto(GENERAL);
  await expect(page.getByTestId('email-subscription').locator('[data-subscribed]')).toHaveAttribute(
    'data-subscribed',
    'false',
  );
});
