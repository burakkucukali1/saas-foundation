import { defineConfig } from 'vitest/config';

// Unit tests only; tests that need Docker live in test-integration/.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
  },
});
