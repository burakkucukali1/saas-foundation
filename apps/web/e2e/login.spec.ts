import { expect, test, type Page } from '@playwright/test';

// Login and logout through the real Keycloak of the local infrastructure, with the fictional
// user alice (docs/adr/0005). Run with `pnpm web:e2e`.

const password = process.env['E2E_USER_PASSWORD'] ?? '';
const sessionCookie = `__Host-${process.env['PROJECT_NAME'] ?? ''}-session`;
const loginCookie = `__Host-${process.env['PROJECT_NAME'] ?? ''}-login`;

async function signInOnKeycloak(page: Page): Promise<void> {
  await expect(page.locator('#kc-form-login')).toBeVisible();
  await page.locator('#username').fill('alice');
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
}

test('signs in with Keycloak and signs out again', async ({ page, context, baseURL }) => {
  expect(password, 'E2E_USER_PASSWORD (run with pnpm web:e2e)').not.toBe('');

  // A protected page sends an anonymous browser to Keycloak.
  await page.goto('/account');
  await expect(page).toHaveURL(/\/protocol\/openid-connect\/auth\?/);
  // The pending login is bound to this browser by a __Host- cookie of its own.
  const [pending] = (await context.cookies(String(baseURL))).filter(
    (entry) => entry.name === loginCookie,
  );
  expect(pending).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
  await signInOnKeycloak(page);

  await expect(page).toHaveURL(`${String(baseURL)}/account`);
  await expect(page.getByTestId('username')).toHaveText('alice');

  const [cookie, ...others] = (await context.cookies(String(baseURL))).filter(
    (entry) => entry.name === sessionCookie,
  );
  expect(others).toHaveLength(0);
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
  // __Host- cookies have no Domain attribute: the browser records the exact host.
  expect(cookie?.domain).toBe(new URL(String(baseURL)).hostname);
  // The browser holds an opaque id, never a token.
  expect(cookie?.value).toMatch(/^[\w-]{43}$/);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${String(baseURL)}/`);
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect((await context.cookies(String(baseURL))).map((entry) => entry.name)).not.toContain(
    sessionCookie,
  );

  // The old cookie is worthless: the server-side session ended at once.
  if (cookie !== undefined) await context.addCookies([cookie]);
  await page.goto('/');
  await expect(page).toHaveURL(`${String(baseURL)}/`);
  await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();

  // Keycloak's session ended too: the next login asks for the password again.
  await page.goto('/account');
  await expect(page.locator('#kc-form-login')).toBeVisible();
});

test('refuses a logout posted from another site or without an Origin, and stays signed in', async ({
  page,
  baseURL,
}) => {
  await page.goto('/account');
  await signInOnKeycloak(page);
  await expect(page.getByTestId('username')).toHaveText('alice');

  for (const headers of [{ origin: 'https://evil.example.test' }, {}]) {
    // page.request shares the browser's cookies, so the session cookie is sent.
    const response = await page.request.post(`${String(baseURL)}/auth/logout`, {
      headers,
      maxRedirects: 0,
    });
    expect(response.status()).toBe(403);
  }
  await page.goto('/account');
  await expect(page.getByTestId('username')).toHaveText('alice');
});

test('a callback that belongs to no login of this browser fails cleanly', async ({ request }) => {
  const response = await request.get('/auth/callback?code=fictional&state=fictional', {
    maxRedirects: 0,
  });
  expect(response.status()).toBe(303);
  expect(response.headers()['location']).toMatch(/\/\?login=failed$/);
  const cleared = response.headers()['set-cookie'] ?? '';
  expect(cleared).toContain(`${loginCookie}=;`);
  expect(cleared.toLowerCase()).toContain('max-age=0');
});
