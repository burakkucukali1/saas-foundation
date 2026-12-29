import { defineConfig } from 'vitest/config';

// Unit tests only; the browser tests live in test-browser/ (pnpm ui:test).
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
  },
});
