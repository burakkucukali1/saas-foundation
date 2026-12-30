import { defineConfig } from 'vitest/config';

// Integration tests against throwaway containers (Testcontainers); Docker must be running.
// Keycloak may take up to 180 s to start (packages/testing/src/keycloak.ts). The hook gets 300 s, so
// that Keycloak's own error is reported and not the hook's.
export default defineConfig({
  test: {
    include: ['test-integration/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 300_000,
  },
});
