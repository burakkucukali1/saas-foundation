import { defineConfig } from 'vitest/config';

// Unit tests only. Tests that need the running local infrastructure live in test-integration/.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
