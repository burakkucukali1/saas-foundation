import { defineConfig, devices } from '@playwright/test';

// End-to-end tests against the local infrastructure (Keycloak, Redis). Run them with
// `pnpm web:e2e` from the repository root, which provides the environment (tooling/scripts/src/web).

const baseURL = process.env['WEB_BASE_URL'];
if (baseURL === undefined) {
  throw new Error('WEB_BASE_URL is not set: run the end-to-end tests with `pnpm web:e2e`.');
}

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: process.env['CI'] !== undefined,
  retries: 0,
  reporter: 'list',
  // No traces, videos or screenshots: they would record the password typed into the login form.
  use: { baseURL, trace: 'off', video: 'off', screenshot: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm run build && pnpm run start',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
