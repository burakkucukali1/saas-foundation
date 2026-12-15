import { defineConfig } from 'vitest/config';

// Integration tests against the running local infrastructure (`pnpm infra:up` first).
export default defineConfig({
  test: {
    include: ['test-integration/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
