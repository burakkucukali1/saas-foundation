# Testing rules

- Testing pyramid: many unit tests (Vitest), fewer integration tests against real PostgreSQL and RabbitMQ (Testcontainers), few end-to-end tests (Playwright) for critical flows only.
- Every change comes with tests for its acceptance criteria. Tests must be able to fail: check a test fails before the fix when practical.
- Run `pnpm verify` after every change; report failures with their output, never hide them.
- Test data is fictional. Never use real people, emails, companies or credentials.
- Tests clean up after themselves (temporary directories, containers).
- Name tests by behaviour (`blocks Write to .env`), not by implementation.
