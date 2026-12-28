import { defineConfig } from 'vitest/config';

// Integration tests against throwaway containers (Testcontainers); Docker must be running. The image
// test builds the service image, so its hooks get a long time limit.
export default defineConfig({
  test: {
    include: ['test-integration/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 600_000,
  },
});
