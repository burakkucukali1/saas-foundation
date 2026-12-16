import { defineConfig } from 'vitest/config';

// Integration tests against throwaway containers (Testcontainers); Docker must be running.
// Keycloak starts slowly when CI runs every package's containers at once (over 160 s seen), so its
// start-up hook gets 300 s.
export default defineConfig({
  test: {
    include: ['test-integration/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 300_000,
  },
});
