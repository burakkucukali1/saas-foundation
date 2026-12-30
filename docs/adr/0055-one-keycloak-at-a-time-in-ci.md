# 0055. Start one Keycloak at a time in CI's integration job

- Status: Accepted
- Date: 2026-12-30
- Amends: docs/adr/0006 (the CI job `integration-keycloak`), docs/adr/0033 (its two packages no longer run at once in CI)

## Context

The CI run on `main` after Stage 50 (52761416484) failed in `integration-keycloak`: `URL /health/ready not accessible after 180000ms`, in both of its packages. It is the only failure of this job in the 24 runs looked at (2026-12-28 to 2026-12-30).

- **The runner was slow before any test ran.** `pnpm install` took 11.2 s and unpacking the package cache 10.2 s. In the 22 passing runs whose logs were read, the install took 1.9 to 5.5 s; the unpacking took 1.0 to 2.9 s in the 11 where the log shows it.
- **The job doubled the load.** `packages/auth` and `apps/web` each start a Keycloak, and both did so at the same time on 2 vCPUs. Measured on a development machine, one run of each case; the two at once shared the same two cores:

  | Speed   | One Keycloak | Two at once       |
  | ------- | ------------ | ----------------- |
  | Full    | 29.5 s       | 50.6 and 51.6 s   |
  | Quarter | 97.2 s       | 184.2 and 200.0 s |

- **Other causes:** not the image pull, since the wait began about 21 s after the start. In the measurement no readiness request took longer than its 1 s limit. Whether memory ran short on that runner is not known: the log does not say.

## Decision

The job runs the two packages in two steps, one after the other. The tests, the 180 s limit and the readiness check stay as they are.

Rejected:

- A higher limit: the load that can be avoided would stay.
- Starting the container again after a failure: ADR 0033 allows no retries, and a slow runner would be as slow the second time.
- A job for each package: the same effect, for the price of a third runner's setup and minutes.

## Consequences

- No second Keycloak competes for the runner. At a quarter of the development machine's speed one was ready after 97 s, about half the limit. How that speed compares with a slow CI runner was not measured, and a runner that is slow enough would still fail.
- A failure in `packages/auth` stops the job before `apps/web` is tested.
- A further package that starts a Keycloak gets a step of its own in this job and a `--filter=!` in `integration-services`.
- `pnpm test:integration` on a development machine is unchanged.
- Verified by: the measurement above, and the job itself on every pull request and push to `main`. A passing run shows that the steps work, not that a slow runner can no longer fail: the old setup passed 23 of 24 times.
