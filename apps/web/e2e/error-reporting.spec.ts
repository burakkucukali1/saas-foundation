import { expect, test, type APIRequestContext } from '@playwright/test';
import { signInAsAlice } from './support.ts';

// Error reporting in the browser (docs/adr/0027), through the real web app: `pnpm web:e2e` points
// SENTRY_DSN at a fake Sentry on this machine (tooling/scripts/src/web/fake-sentry.ts), and these
// tests read what arrived there. Nothing goes to a real Sentry project.

const receivedUrl = process.env['E2E_SENTRY_RECEIVED_URL'] ?? '';
const sessionCookie = `__Host-${process.env['PROJECT_NAME'] ?? ''}-session`;

async function envelopes(request: APIRequestContext): Promise<string[]> {
  const response = await request.get(receivedUrl);
  return ((await response.json()) as { envelopes: string[] }).envelopes;
}

/** The error events in the envelopes that mention `marker`. */
function eventsWith(all: readonly string[], marker: string): Record<string, unknown>[] {
  return all
    .filter((envelope) => envelope.includes(marker))
    .flatMap((envelope) => envelope.split('\n'))
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((item) => 'exception' in item);
}

test('a browser error reaches Sentry with the service only: no page, cookies, user or secrets', async ({
  page,
  context,
  baseURL,
}) => {
  expect(receivedUrl, 'E2E_SENTRY_RECEIVED_URL (run with pnpm web:e2e)').not.toBe('');
  await signInAsAlice(page, '/account');
  await expect(page.getByTestId('username')).toHaveText('alice');

  // The page may send reports to Sentry's origin, and nowhere else new.
  const response = await page.request.get('/account');
  const policy = response.headers()['content-security-policy'] ?? '';
  const connect = policy.split('; ').find((entry) => entry.startsWith('connect-src ')) ?? '';
  expect(connect.split(' ').slice(1)).toEqual(["'self'", new URL(receivedUrl).origin]);

  // At an address with a query, which nothing of the page's address on the event may carry.
  await page.goto('/account?probe=fictional-query-value');
  await expect(page.getByTestId('username')).toHaveText('alice');

  const marker = `e2e-browser-failure-${String(Date.now())}`;
  // An unhandled rejection in the page, with a secret in its message. Repeated until the SDK, loaded
  // after hydration, has seen one.
  await expect
    .poll(
      async () => {
        await page.evaluate((text) => {
          void Promise.reject(new Error(`${text} password=fictional-e2e-password`));
        }, marker);
        return eventsWith(await envelopes(page.request), marker).length;
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);

  const all = (await envelopes(page.request)).filter((envelope) => envelope.includes(marker));
  const [event] = eventsWith(all, marker);
  expect(event?.['tags']).toEqual({ service: 'web-browser' });
  expect(event?.['environment']).toBe('e2e');
  // Sentry would store the sender's IP address unless the SDK says not to infer it.
  expect(event?.['sdk']).toMatchObject({ settings: { infer_ip: 'never' } });
  for (const field of ['request', 'user', 'breadcrumbs', 'contexts', 'extra']) {
    expect(event, field).not.toHaveProperty(field);
  }
  const text = all.join('\n');
  expect(text).toContain('password=[REDACTED]');
  expect(text).not.toContain('fictional-e2e-password');
  const [session] = (await context.cookies(String(baseURL))).filter(
    (cookie) => cookie.name === sessionCookie,
  );
  expect(session?.value ?? '').not.toBe('');
  expect(text).not.toContain(session?.value ?? 'no-session');
  // No page address: it can name the tenant, and its query can carry anything. A safeguard only:
  // this reporter adds no request data, and frames of code run here are `<anonymous>`. That a
  // frame's page address keeps only its origin and path is shown by scrub.test.ts.
  expect(text).not.toContain('fictional-query-value');
  expect(text).not.toContain(`${String(baseURL)}/account`);
});
