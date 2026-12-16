import { defineConfig } from 'vitest/config';

// Integration tests against throwaway containers (Testcontainers); Docker must be running.
// Each test file starts its own PostgreSQL and RabbitMQ: the files run one after another, so that
// they do not starve the other packages' containers (Keycloak) of CPU when CI runs all at once.
export default defineConfig({
  test: {
    include: ['test-integration/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
