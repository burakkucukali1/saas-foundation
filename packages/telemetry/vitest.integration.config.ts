import { defineConfig } from 'vitest/config';

// Integration tests against throwaway containers (Testcontainers); Docker must be running.
export default defineConfig({
  test: {
    include: ['test-integration/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
