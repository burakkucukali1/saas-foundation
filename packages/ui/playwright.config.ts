import { defineConfig, devices } from '@playwright/test';

// Browser tests of the components: the theme swap and the axe checks (docs/adr/0016). They render
// static markup into a page, so they need Chromium but no server: `pnpm ui:test`.
export default defineConfig({
  testDir: 'test-browser',
  forbidOnly: process.env['CI'] !== undefined,
  retries: 0,
  reporter: 'list',
  use: { trace: 'off', video: 'off', screenshot: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
