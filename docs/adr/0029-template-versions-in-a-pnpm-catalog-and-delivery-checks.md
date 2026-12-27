# 0029. Keep the template's dependency versions in a pnpm catalog, and check delivery to Sentry and Grafana Cloud

- Status: Accepted
- Date: 2026-12-28

## Context

Dependabot's grouped pull requests (#18, then #25: 23 minor and patch updates) failed CI twice for
the same two reasons:

- typescript-eslint 8.76 extended `prefer-optional-chain` to `x !== null && x.a === ''` chains. Two
  URL checks fail it: `packages/auth/src/issuer.ts` and `packages/authz/src/config.ts`.
- Template drift. Dependabot bumped testcontainers in `examples/sample/package.json`, but it does not
  know `tooling/service-template/package.json.template`, which is not a manifest name. `pnpm
check:template` and its test compare the two (ADR 0007), so every bump of a dependency they share
  fails, and only a person can fix it.

The task was to take the updates in a stage of our own, fix the breakage in code, and make sure
future bumps of shared dependencies no longer fail on drift, in the simplest way. It also asked for
proof that Sentry (ADR 0027) and Grafana Cloud (ADR 0028) receive data. Neither had been checked
against a real project.

What the documentation says (checked 2026-12-28):

- pnpm: "The top-level `catalog` field allows users to define a catalog named `default`", and
  "The `catalog:` protocol can be used instead of the version range itself"
  ([catalogs](https://pnpm.io/catalogs)). It is removed on `pnpm pack` and `publish`.
- GitHub: "Starting today, Dependabot fully supports `pnpm` workspace catalogs" (changelog of
  2025-02-04,
  [Dependabot now supports pnpm workspace catalogs (GA)](https://github.blog/changelog/2025-02-04-dependabot-now-supports-pnpm-workspace-catalogs-ga/)).
  The post does not say how a grouped update writes the catalog entry.
- Grafana Cloud access policies list the scopes `metrics:write`, `logs:write` and `traces:write`
  ("Write metrics/logs/traces to a Grafana Cloud stack")
  ([access policies](https://grafana.com/docs/grafana-cloud/security-and-account-management/authentication-and-permissions/access-policies/)).
  The OTLP page names no scope. It says to create the token from the stack's OpenTelemetry tile
  ([send data over OTLP](https://grafana.com/docs/grafana-cloud/send-data/otlp/send-data-otlp/)).

## Decision

1. **The template's outside dependencies come from pnpm's default catalog.**
   - `pnpm-workspace.yaml` gets a `catalog:` with the ten versions the template shares with the
     services generated from it: zod, @types/express, @types/node, @types/pg, amqplib, eslint, pg,
     testcontainers, typescript and vitest.
   - `package.json.template` and `examples/sample/package.json` name each of them as `catalog:`. A
     bump changes the one catalog entry, which Dependabot updates, so the template and the sample
     cannot drift on a version.
   - A unit test in `tooling/scripts/test/service-template.test.ts` keeps it that way. Every
     non-workspace dependency of the template must be `catalog:` and must have an entry in the
     catalog.
   - The other workspace packages keep their own pins. Moving them is not needed for the drift and
     would be a wider change. Dependabot bumps them in the same grouped pull request.
   - Rejected:
     - Dependabot cannot be pointed at a `.template` file.
     - A sync script still leaves every Dependabot pull request red until a person runs it on a
       branch of their own (Dependabot's branches cannot be pushed to, ADR 0014).
     - Renaming the template to `package.json` would make it a workspace package with its
       placeholders as names (ADR 0007).
2. **Lint findings are fixed in code**, never by turning the rule off: `url?.search === '' && …`
   is false for an unparsable URL (`URL.parse` gives `null`), as `url !== null && …` was, and
   TypeScript narrows `url` after it. The existing tests for an unparsable value still pass.
3. **`pnpm sentry:check` sends one test error** (`Error: sentry:check test event`, tag
   `service=sentry-check`). It uses the setup of the services and the web server
   (`startErrorReporting`, the allowlist in `scrub.ts`), with the env file's `SENTRY_*` values read
   as `web:dev` reads them (`errorReportingEnv`). It prints only `sent`, `off: SENTRY_DSN is not
set` or `failed: HTTP <status>` / `timeout` / `not delivered`, from the transport's answer
   (the SDK's `afterSendEvent` hook). It never prints the DSN.
4. **The collector's own metrics are scraped by the local Prometheus** (job `otel-collector`, port
   8888 on the compose network only, not published). They show, per exporter, what was sent
   and what failed (`otelcol_exporter_sent_spans`, `…_sent_log_records`, `…_sent_metric_points`,
   and `otelcol_exporter_send_failed_*`). This is how delivery to Grafana Cloud is checked without
   reading its credentials. The pinned collector writes them without a `_total` suffix (checked by
   running it).

## Consequences

- The packages outside the catalog pin the same versions themselves (zod, eslint, typescript,
  vitest and others). Dependabot moves the catalog entry and those pins as separate updates of one
  grouped pull request, so they can differ for a while; `ignore` for typescript `>=6.1.0` covers
  both, which keeps ADR 0002's 6.0.x rule.
- `pnpm sentry:check`'s code lives in `packages/error-reporting/scripts/`, outside `src/`, and is
  reached through the package export `./check-cli`, which `tooling/scripts` declares as a
  dependency. A setting that does not parse prints only its error class.

- A Dependabot pull request that bumps a catalog dependency changes `pnpm-workspace.yaml` and the
  lockfile. Not verified until Dependabot's next run: that the grouped update writes the catalog
  entry and passes `check:template`. If it does not, that pull request fails as before and shows
  it.
- Dependabot does not see the `turbo@…` pin in the Dockerfiles' `npm install --global` line. This
  stage moved it by hand to the root's version (2.11.17). Keeping the two in step is still a person's
  job (deferred).
- `pnpm service:new` writes `catalog:` into the new service. It resolves because every generated
  service is a workspace package. After `project:remove-sample` the catalog stays, for the template.
- The Dockerfiles' `turbo prune` handles the catalog: `pnpm images:scan` builds and scans the
  tenancy image, and the sample image is built by the image test in `pnpm test:integration`.
- Sentry gets one event per `pnpm sentry:check`. It counts against the project's quota like any
  other event.
- The data-dependent tests were made independent of what earlier runs or local use left behind:
  - `infra:test`'s CONNECT test now also accepts a service's roles on that service's own silo
    databases (`<service>_<32 hex>`, `siloDatabaseName`), and nothing else;
  - the e2e tenant switcher test checks that alice's tenants are offered and West, where she is no
    member, is not. It no longer compares the whole list.

## Verification

- `pnpm verify`. The catalog test fails when one template dependency is pinned again (checked). The
  drift test then fails too.
- `packages/error-reporting/test/check.test.ts` runs the real CLI against a fake Sentry:
  - `sent` and an event carrying only the `service` tag, with no request, user, breadcrumbs, extra
    data or server name;
  - `failed: HTTP 403`, without the DSN's key in the output;
  - `off` and nothing sent without a DSN.
    The 403 test fails if any status counts as sent (checked).
- `tooling/scripts/test-integration/infra.test.ts` checks that Prometheus scrapes the collector's
  per-exporter metrics.
- The real runs on 2026-12-28 are in `docs/stage-log.md` (Stage 22).
