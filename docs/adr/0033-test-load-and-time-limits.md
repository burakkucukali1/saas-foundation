# 0033. Bound the load of the test runs, and give each test a time limit that fits its work

- Status: Accepted
- Date: 2026-12-28
- Amended by: docs/adr/0055 (CI's Keycloak job runs its two packages one after the other)

## Context

`docs/stage-log.md` records tests that failed once and passed when run again:

1. `examples/sample`'s image test, in CI: `SocketError: other side closed` on a POST sent right
   after `/health/ready` (recorded in Stage 21, from PR #24's CI).
2. Under the full `pnpm test:integration` run, each passing alone:
   - an ECONNRESET on the export test's POST to the collector (Stage 22);
   - access's "two owners removing each other" test, whose PostgreSQL connection timed out
     (Stage 22). The exact error text was not kept; a pool connect timeout (5 s,
     `packages/db/src/pool.ts`) is the likely reading;
   - an ECONNRESET in a messaging test (Stage 24).

   In the same period, Trivy's download failed with "cannot allocate memory" while the
   integration suite ran (Stage 20).

3. Two `@workspace/error-reporting` tests that start a Node process, at Vitest's 5 s limit,
   during `pnpm copy:drill`'s uncached `verify` (Stage 27).
4. `members.spec` timeouts: the long members test at the 30 s default with every step done
   (Stage 18, then given 90 s); the plan-limit test at 30 s (Stage 19, then given 90 s) and again
   in a run that took 3.6 instead of 2.1 minutes (Stage 20); a sign-in in `members.spec` (Stage 24).

Stage 22 answered the export test with a retry of the POST. That hides a failure instead of
removing its cause.

**The keep-alive hypothesis was checked first.** All the clients in this repository
(`createApiClient`, the access client of `packages/authz`, tenancy's member checks, the tests)
use Node's global `fetch` (undici). `startServer` closes an idle keep-alive connection after 5 s
and says so in its `Keep-Alive: timeout=5` header. Measured in this stage, with Node 26.13.1 and
its undici 8.12.4 on the host, against the real `startServer`:

- undici reused an idle connection after gaps of up to 2.9 s, and opened a new one after gaps of
  3.1 s and more. So it gives up a socket about 2 s before the server's limit.
- 10 000 back-to-back GET-then-POST pairs answered 401, 50 in parallel (case 1's pattern), and
  420 pairs with idle gaps of 2.9, 3.1, 3.9, 4.1, 4.9, 5.0 and 5.1 s: none failed.

No race between `startServer` and undici was found on the host. Case 1 ran through a container
(`node:26.15.0-alpine`) and Docker's port forwarding on a Linux runner; that path was not probed.

**What the integration and verify failures share is load.**

- `pnpm test:integration` ran up to 10 of its 13 packages at once (Turbo's default). Each package
  ran its test files in parallel, and each file starts its own containers; six packages build a
  service image first. CI runs it on a 2-vCPU runner (a private repository's,
  `.github/workflows/ci.yml`).
- With at most 4 packages at once, the whole run took 3 min 01 s; with 10, 3 min 15 s (one run
  each, the same machine, 20 cores). The difference is within noise. The extra parallelism did not
  make the run faster; it only raised the peak load.
- Each error-reporting test starts a Node process that loads the Sentry SDK: 0.4 s on an idle
  machine. It ran on Vitest's default 5 s limit while `verify` lints, typechecks and tests every
  package at once. Other tests that start a process asynchronously set their own limit (20 to 60
  s: `packages/config`, `packages/http`, `packages/telemetry`, `apps/web`'s server report,
  `tooling/scripts`'s format hook).
- In the fifth run of this stage, at four packages, messaging's "provisions idempotently" test
  failed at its 60 s limit. It runs the broker's provisioning script, which starts `rabbitmqctl`
  (an Erlang VM) 33 times. In the other runs it took 25 to 41 s. The same script in the suite's
  `beforeAll` had the hook's 180 s.

**The e2e cause is unknown.** In this stage's three `pnpm web:e2e` runs (32 of 32 each), the
`members.spec` tests took 0.5 to 10.5 s. The records point to slowness under load (a run 70 %
longer than usual). Every call the web app's server makes has its own 10 s limit (the services
through `createApiClient`, and Keycloak). That does not bound the browser's page waits, Keycloak's
own pages, or a chain of several calls.

## Decision

- `pnpm test:integration` runs at most four packages at a time
  (`turbo run test:integration --concurrency=4`). CI's two integration jobs use the same script.
- A test that starts a process or a container has a time limit that fits that work under a full
  run. The two error-reporting suites get 30 s, and each child they start is ended after 20 s,
  so a hang fails with the child's output and leaves no process behind. Messaging's second
  provisioning gets the 180 s its first one has. A limit bounds a wait.
  It never repeats a failed step.
- No retries in tests for a connection that failed. The export test's retry is removed, so a
  reset fails the test again and shows up.
- A test that waits for other work to block (access's lock tests) fails with that work's own
  error if it fails first. Before, a connection that could not be opened showed up as "never
  waited" after 10 s.
- A failure that happens once is recorded in `docs/stage-log.md` with its exact error and what ran
  at the same time, and investigated in its own stage, as this one was.

Recommended over:

- **Retrying failed requests or failed tests** (Vitest `retry`, Playwright `retries`). It hides
  real faults.
- **Raising every time limit.** A larger limit for a test whose work is small would hide a hang.
- **One shared set of containers for all integration tests.** Fewer containers, but each test
  would depend on the others' data. It is a large change, and the bound addresses the load seen
  in the recorded failures.
- **`--concurrency=1`.** Thirteen packages one after another: not measured, but several take
  minutes alone.

## Consequences

- The integration run takes about as long as before and starts fewer containers at once.
- A product that adds packages with integration tests keeps the bound. Raise it only with a
  measured run time to show for it.
- What stays open, environmental or unexplained (`docs/stage-log.md`, Stage 28):
  - a host-to-container connection reset or connect timeout by Docker's port forwarding under
    other load on the machine. Not reproduced in this stage;
  - case 1 through the container path;
  - the e2e timeouts.

  If one comes back, record its exact error and what else ran. Do not add a retry. Screenshots
  and traces stay off (they would record the password), so the error context's page snapshot and
  call log are what names the step that waited.

- Verified by: the two keep-alive probes above (run in this stage, kept out of the repository);
  `pnpm test:integration` and `pnpm web:e2e`, three runs each in a row, and the CI run of the
  stage's pull request (`docs/stage-log.md`, Stage 28).
