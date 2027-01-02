# Stage log

Each merged stage appends a short summary: what changed, the decisions taken, and what is deferred (docs/adr/0014). Details live in the ADRs and the CHANGELOG.

## Stage 7: access (2026-12-16)

**What changed**

- `services/access`: roles per tenant and assignments with a scope (the tenant or one resource), stored under row-level security. It offers a decision API that answers for the caller's own token and denies by default. The tenant's assignment list is paged and says when the limit cut it short (`hasMore`).
- `@workspace/contracts`: the permission catalog in code, with keys `<service>.<resource>.<action>`, and the `owner` system role. Also the access service's v1 API and event contracts.
- `@workspace/authz`: the access client.
  - Decisions are cached for 30 seconds, for at most 10,000 entries.
  - Each instance listens on its own queue and forgets cached decisions on access events. It forgets all of them on every reconnect.
  - Guards on every operation. A service refuses to start if an operation declares a permission that nothing checks.
- Service template and sample: every operation needs a token and a permission. `service:new` and `project:remove-sample` keep the catalog up to date.
- `issuerUrl` moved from the tenancy service into `@workspace/auth`.
- Workflow: Claude may open and squash-merge stage pull requests, under the three conditions of ADR 0014.

**Decisions**

- ADR 0013:
  - Permissions are code; roles and assignments are per-tenant data.
  - No escalation: giving, taking away, creating or deleting a role needs every permission of that role.
  - The last tenant-wide owner cannot be removed. The owner rows are locked first, so two concurrent removals cannot both succeed.
  - Only assignment changes and role deletion emit events; creating a role does not.
- ADR 0012 amendment: cache invalidation uses no inbox. Its message is only a hint to forget.
- ADR 0009 amendment: the token audience stays `api`.
- ADR 0014: Claude opens and merges stage pull requests under fixed conditions.

**Deferred**

- Removing a member's assignments when they leave a tenant: Stage 8 (tenant provisioning).
- The administrative revocation route: Stage 9, with platform administration.
- Per-service token audiences or a token exchange: before production, or once services are run by others.
- Editing a role's permissions, and paging the role list: when a product needs them.
- Limits per subject on the decision cache, if cache flooding turns out to matter.
- Accepted risks, recorded in ADR 0013:
  - a token can be replayed between services through the shared `api` audience;
  - a short window between a check and a write.

## Stage 8: tenant provisioning (2026-12-16)

**What changed**

- `pnpm cli tenant create --slug --name --owner [--placement pool|silo]` provisions a tenant as a saga, run by a CLI in the tenancy service. Its steps:
  - register the tenant;
  - create and migrate its own databases (silo only);
  - have the access service give the owner the `owner` role, and wait for its answer;
  - activate the tenant.
- A failure undoes the steps already done, in reverse, and marks the tenant `failed`. Running again returns an active tenant, resumes an unfinished run or retries a failed one. An undo that stopped half-way leaves the saga `compensating`; the next run finishes it before retrying, so it never goes forward from a half-undone saga.
- The tenancy service has an outbox and publishes `member.added`, `member.removed` and `tenant.provisioned`. Its API shows only active tenants.
- The access service gives and removes roles on those membership events and answers each `member.added`.
- `@workspace/tenancy` (new): services made from the template learn each tenant's placement from `tenant.provisioned` and route silo tenants to their own databases. A tenant they have not heard of gets 503.
- `@workspace/db` creates, lists and drops silo databases. A service's migration step migrates them too.

**Decisions**

- ADR 0015:
  - The orchestrator is an operator CLI. There is no HTTP route for provisioning.
  - The saga's state is in the tenancy database. Every step and every undo can run again without harm. `activate` is the pivot: nothing after it is undone.
  - Silo placement is only for tenant-data services (those made from the template); platform services keep every tenant in their own database.
  - Services learn placements from events and fail closed. A placement never changes.
  - A read-only lookup by slug across tenants, behind `app.provisioning`.
- ADR 0010, 0012 and 0013 amendments: placement routing, the generic conflict for a taken slug, the tenancy outbox and the owner role are done.

**Deferred**

- An API to add and remove members other than the owner (the access side handles any member already).
- Silo databases for a tenant-data service added after its silo tenants were provisioned.
- Moving tenants between placements; deleting tenants; self-service sign-up.
- A database role for creating silo databases outside local development (locally the superuser).
- A relay in the running tenancy service (only the CLI publishes for now).
- Running `pnpm cli` against the local infrastructure end to end: it needs the access service running there, which no local command starts yet (unverified; the CLI itself is tested end to end in containers).
- Accepted risks, recorded in ADR 0015:
  - the owner's removal on compensation is not confirmed before the tenant is marked failed (membership events carry versions, so out-of-order delivery cannot undo a later change);
  - the CLI runs the tenant-data services' migrations with their migrators' credentials, from a checkout;
  - every instance holds one pool per silo tenant.

## Stage 9: frontend foundation (2026-12-16)

**What changed**

- `@workspace/design-tokens`: `tokens.json` is the one theme file; Tailwind's own palette and scales are removed, so only tokens exist.
- `@workspace/ui`: `Button`, `Card`, `Label`, `Input`, `Select`, `Alert`, `Badge`, styled only with token classes.
- `@workspace/web-core`: the API client (responses parsed with Zod), the query client, locale helpers, the tenant switcher and the error fallback.
- Theme lint: `theme/no-literal-styles` refuses literal colors and lengths, Tailwind arbitrary values, palette classes and inline styles in components.
- The web app:
  - has tenant pages `/t/{slug}`, with the tenant switcher and the tenant's roles (listed and created through the access service);
  - is translated with next-intl (`en`, `de`);
  - prefetches server state with TanStack Query;
  - sends a nonce-based CSP and security headers.
- `pnpm web:dev|web:e2e` start the tenancy and access services locally; `web:e2e` provisions three fictional tenants. So `pnpm cli tenant create` now also runs end to end locally (deferred in Stage 8).
- CI: a new job `ui` runs the component browser tests, swaps the theme file for the fixture, runs them again, and checks that only the theme file changed.
- Review fixes: JSON bodies are capped at 16 KiB (413); `apiPath` refuses `.` and `..`; the page dependency rule covers every file under `src/app` except route handlers.

**Acceptance criteria and their tests**

- Lint bans literal colors, lengths and arbitrary values in `ui`: RuleTester cases; the rule applies to `ui`, `web-core` and the app's components.
- Every component is rendered with the default theme and with a fixture theme that changes only the token file, and its computed styles match each file's values: `packages/ui/test-browser/theme.spec.tsx`. Pointing a component at the wrong token fails both runs.
- No component file changes between the two runs: a hash of the sources and the markup in the test; CI runs the tests again with the fixture copied over `tokens.json` and checks that only that file changed.
- Every locale has the same keys: `apps/web/test/messages.test.ts`.
- axe passes on the components (both themes) and on the tenant and home pages.
- Playwright: alice signs in, picks a tenant, and sees only its data. Her role in North is absent in South and the other way round, also after a reload; bob's tenant is 404 for her in pages and in the API, for reading and for creating a role. Making the backend-for-frontend read another tenant's roles fails the test.

**Decisions**

- ADR 0016:
  - shadcn/ui-style components without Radix or class-merging libraries until one is needed;
  - next-intl without locale routing (the locale comes from Accept-Language);
  - tenant URLs that the server resolves through the tenancy service on every request;
  - an Origin check plus JSON bodies instead of CSRF tokens;
  - a nonce-based CSP set by the proxy;
  - the sample page shows the tenant's roles, so `apps/web` does not depend on the deletable sample service.
- ADR 0009 amendment: CSRF and security headers done; the revocation route waits for platform administration.

**Deferred**

- The administrative revocation route: with platform administration (docs/adr/0013).
- A locale switcher (a cookie over Accept-Language); Radix primitives; dark mode or a second theme in one app.
- Running the sample service locally for the web app.
- `Strict-Transport-Security`: with hosting.
- Deleting the roles the e2e tests create (accepted: they collect in the local tenants).

## Stage 10: observability end to end (2026-12-16)

**What changed**

- The web app is traced (Next.js's spans, redacted), and its calls to the services carry `traceparent`.
- The decision-cache listener of every service made from the template traces each access event as a consumer span, in the publisher's trace.
- Request logs carry `tenantId` and spans carry `tenant.id` for every operation with a `tenantId` path parameter. It is never a metric label.
- `pnpm web:dev|web:e2e` start the services with telemetry, and also start the sample service as a consumer. Its database and broker user are provisioned locally, in blocks that `project:remove-sample` deletes.
- The web app deletes roles, so the e2e tests clean up after themselves.
- Grafana provisions the dashboard "Services overview" and the alert rules "Dead letters waiting" and "Server errors above 5 %" from files. Prometheus scrapes RabbitMQ's per-queue depth.
- Exported telemetry no longer names the host, the process owner or the command line.
- After the reviews:
  - The web app ignores trace context from the browser, outside `web:e2e`.
  - Only W3C trace context is propagated, and every trace is recorded.
  - Span names keep no URL or query string, so Tempo's span metrics get no ids.
  - The decision-cache queues are not scraped.
  - The 5xx rule has a value for every service.
  - The migrator's connection string reaches only the migration step.
  - The tests' logins no longer reach the web app.

**Acceptance criteria and their tests**

- One request is one trace across web, tenancy, access and a consumer in Tempo: `apps/web/e2e/observability.spec.ts`. The test deletes a role with a trace id it chose, then finds spans of `web`, `tenancy`, `access` and `sample`, the sample's own being `process access event`. No span name holds the role's or the tenant's id. Dropping the undici instrumentation, the listener's span or the span-name redaction fails it.
- Logs can be queried in Loki by tenant, and redaction holds there: the tenancy and access request lines are found by `tenantId` and trace id. A fake JWT sent as request id, bearer token and query value is `[REDACTED]` in Loki and absent from Loki and Tempo. Removing the logger's JWT pattern fails the test. Query values sent to the web app (a fictional OAuth code, state and token) are absent from its spans.
- Dashboards and alert rules are provisioned from files.
  - `pnpm infra:test` checks:
    - the dashboard is provisioned with PromQL that Prometheus accepts and LogQL that Loki accepts;
    - both rules come from the file and evaluate with health `ok`;
    - a message in a fictional dead-letter queue shows up in the dead-letter rule's own query.
  - The e2e test checks that Prometheus has the services' HTTP metric under `job`, that the 5xx rule's query returns a series for access, and that Prometheus sees the access service's dead-letter queue.

**Decisions**

- ADR 0017:
  - the tenant is bound after parameter parsing and before authorization, as `tenantId` in logs;
  - the sample runs locally as the consumer, which reverses ADR 0016's deferral (decided by the user);
  - the traced request deletes a role, because only a change of decisions is published;
  - the tests read Tempo and Loki through Grafana's proxy;
  - no process or OS resource attributes.
  - the web app is the edge: incoming trace context is ignored unless the e2e flag is set; no baggage; every trace recorded;
  - the unauthorized tenant id stays inside `@workspace/http`;
  - no host resource attributes; span names without URLs.
- ADR 0012 and 0016 amended: the dead-letter alert is done, the sample runs locally, and the tests now delete their roles.
- Reviews: no critical findings.
  - Security: 1 medium, 5 low, all fixed.
  - Tests: 3 high, 5 medium, all fixed; 6 of 7 low fixed.
  - Architecture: 1 high, 4 medium, all fixed; 5 of 7 low fixed.
- CI on the pull request:
  - The first attempts failed on Docker Hub pulls (refused logins and rate limits on the shared runners); a later attempt pulled the images.
  - Then two observability tests timed out: Loki refused every log write with "Ingester is shutting down", Loki 3.7's answer when the disk under its write-ahead log is more than 90 % full.
  - The CI job now frees disk space before `infra:up` and prints disk usage and full Loki, Tempo and collector logs on failure.
  - `infra:test` reads a log record back from Loki.
- Re-reviews of the fixes: no critical or high finding.
  - Tests: 3 medium and 2 of 3 low fixed. The web redaction test now waits for both requests' spans; the HTTP metric labels are checked; the metric test sends its own request.
  - Architecture: 4 low, all addressed: ADR 0013 and 0005 marked as amended; `edgePropagator` no longer exported to the services; both marker styles explained; shell inheritance noted.
  - Security: 2 low left open (below).

**Deferred**

- The broker's `max_message_size` (needs a RabbitMQ configuration file).
- Contact points and notification policies: with hosting.
- The web app's logs in Loki (Next.js bundles pino).
- A viewer-only Grafana service account for the tests (the admin login is local only).
- Checking the traced tenant against an independent source, and which service span carries `tenant.id` (unverified).
- A non-member's refused requests are logged under the tenant id in their path, as ADR 0017 decides. A separate `requestedTenantId` until the guard allows the request would keep them apart (security re-review, low).
- The web app's flush on SIGTERM may be cut short by Next.js's own exit, and no end-to-end test runs the web app without the trust flag (security re-review, low and note).
- The dashboard's tenant textbox accepts a backtick; only matters with restricted Loki access.

## Stage 11: CI/CD, environments and secrets (2026-12-18)

**What changed**

- Changesets versions every workspace package at one version, with package changelogs. Nothing is published to a registry. The first version, 0.1.0, is pending in `.changeset/`.
- `pnpm images:scan` builds the images of `services/*` (tenancy and access; not the sample). It writes a CycloneDX SBOM and a Trivy report per image, and fails on a CRITICAL vulnerability that has a fix. HIGH and unfixed CRITICAL findings are listed in the job summary. `pnpm images:selftest` proves the gate fails on a fixture.
- CI job "Container images" on every pull request.
- `release.yml`, on a tag `v*.*.*`:
  - checks that the commit is on `main` and that the tag matches the version;
  - scans, then pushes `ghcr.io/<owner>/<project>-<service>:<version>` (private by default);
  - creates the GitHub release with the SBOMs and reports.

  `packages: write` and `contents: write` each stay in one job. `GITHUB_TOKEN` is the only secret.

- `pnpm check:secret-sources` (in `verify`): secrets only in the generated `.env` (environments `local` and `ci`) and `GITHUB_TOKEN`.
- `pnpm check:workflows` allows writes only to `contents` and `packages`, only in jobs of tag-push workflows.
- The service template takes the workspace version. `copy:drill` bumps the version in the renamed copy and checks the tag.

**Acceptance criteria and their tests**

- A tag publishes the packages (versions) and the images.
  - `release-workflow.test.ts` checks the trigger, the permissions per job and the step order: commit on `main` and tag check, then selftest, then scan, then login and push. It also checks that nothing carries on after a failure.
  - `images.test.ts` covers the tag and version checks, the image names, the released services, and the workspace being private at one version under one fixed Changesets group.
  - `copy:drill` runs `changeset version` and `release:check-tag` in a renamed copy with a new service, then `pnpm verify`.
  - Not verified: the release workflow itself has not run. Pushing a tag publishes images, which is the owner's call.
- A critical CVE fails the build.
  - `vulnerability-gate.test.ts` covers the gate: CRITICAL with a fix fails, an image without a detected OS fails, HIGH and unfixed CRITICAL are only reported.
  - `pnpm images:selftest` runs the real Trivy on a fixture with CVE-2021-44906, and fails when the gate is inverted.
  - `images:scan` locally: both images pass, with 3 HIGH each in busybox.
- No secret outside .env or GitHub secrets: `secret-sources.test.ts` and `pnpm check:secret-sources`. It checks:
  - the generated example keys;
  - Compose taking secrets from `.env` only;
  - workflow secrets (raw and parsed YAML, quoted and escaped forms);
  - no tracked secret files.

  Mutations of each check fail its tests.

**Decisions**

- ADR 0018. The owner decided:
  - versions only, no registry;
  - the service images, private on GHCR;
  - fail on a CRITICAL with a fix;
  - environments as configuration, with no GitHub Environment.
- Trivy 0.77.0 from GHCR, pinned by digest, and its signature checked against Trivy's release workflow (cosign). Not Docker Hub, and no Trivy action, after the March 2026 compromise.
- Our code decides from Trivy's report. The scanner runs without a Docker socket or capabilities.
- Amended: ADR 0003 (releases without a registry), 0005 (environments), 0007 (images released; template version), 0014 (releases are the user's; review the release code before a tag).
- Reviews: no critical findings.
  - Architecture: 1 high, fixed: a version bump would have broken `check:template`. The template now takes the workspace version, and `copy:drill` runs the bump. 3 medium and 6 low, fixed or documented.
  - Tests: 1 high, fixed: a test pinned the repository's service list. 4 medium and 7 low, fixed.
  - Security: 3 medium, fixed:
    - the tagged commit must be on `main`;
    - quoted or escaped secrets in workflows are found;
    - 6 low fixed or deferred (push from a separate job).
- Re-reviews: no critical or high finding.
  - Fixed after them:
    - the review list before a tag names everything the publishing job runs;
    - an unanswered registry query refuses the push;
    - one version pattern;
    - an empty OS name fails the gate;
    - the cache test catches `actions/cache`.
  - Left open (low):
    - whether `origin/main` exists in a tag run (it fails closed if not), until the first release;
    - `push.followTags` is not covered by the push guard. It is unset here.
- CI on the pull request: the first run failed in an existing test.
  - The theme lint test's first case paid ESLint's cold config load: 6.3 s on the runner against a 5 s limit, where the last run on `main` took 0.65 s.
  - That load now happens once in `beforeAll`, under its own limit.

**Deferred**

- Image signing, provenance attestations, the SBOM attached in the registry, `latest` tags: with hosting.
- Pushing from a job that runs no repository code.
- A refreshed `node:26.15.0-alpine` digest for the busybox HIGH findings.
- Tag rulesets (not available on GitHub Free for a private repository); until then, the person's review before tagging.

## Stage 12: entitlement and metering (2026-12-18)

**What changed**

- `services/entitlement`, made with `pnpm service:new` from the template, its notes slice replaced:
  - the plan catalog in code: example plans `free` (default), `standard`, `enterprise`; features; the meters `members` (a gauge) and `api-calls` (monthly, UTC);
  - `GET /tenants/{id}/entitlements`, `GET /tenants/{id}/features/{feature}`, and `POST /tenants/{id}/usage/{meter}`. A recording is all or nothing; past the limit it answers 409;
  - the operator CLI `node src/cli.ts plan assign --tenant <id> --plan <key>`. No HTTP operation changes a plan;
  - the members gauge, kept from `tenancy.member.added.v1` and `tenancy.member.removed.v1`, applying versions forwards only;
  - the events `entitlement.plan.changed.v1` and `entitlement.limit.reached.v1` (also published when a downgrade leaves usage at the new limit);
  - one database for every tenant (control-plane data): no placement consumer, no silos.
- `@workspace/contracts`: `entitlement-v1.ts`, and the permissions `entitlement.entitlements.read` and `entitlement.usage.record`.
- `apps/web`: a server-rendered plan panel on the tenant page. It is hidden for members without the read permission, and says so when the service does not answer. New required `ENTITLEMENT_URL`.
- `web:dev|web:e2e` start the entitlement service (port `portBase+403`).

**Acceptance criteria and their tests**

- Plans, features and limits:
  - `test/domain.test.ts`: every plan names a limit for every meter, and keys match the event contract;
  - a tenant the service has not heard of, or on a removed key, is on the default plan.
- Usage counters and limit checks:
  - `test/domain.test.ts` and `test/entitlements.test.ts`: all or nothing, `limit.reached` once from below, a new month starts at zero, unlimited meters, the overflow bound;
  - `test/http.test.ts`: 409, 404 and 422 problems, and access for each operation;
  - integration: 20 concurrent recordings never pass the limit and publish `limit.reached` once.
- Fed by events:
  - `test/entitlements.test.ts`: the gauge counts, ignores stale and repeated events, and reports its limit once;
  - `test/membership-handlers.test.ts`: the event-to-use-case mapping;
  - integration: 8 concurrent members are counted exactly;
  - the image test: a tenancy event published as the tenancy broker user is counted by the running image.
- Plan changes:
  - unit tests;
  - integration: 20 concurrent assignments form one chain; a recording and a plan change wait for each other in both orders;
  - the image test: the CLI publishes `plan.changed` as the service's broker user, and exits 2 for an unknown plan.
- Mutations:
  - removing the counter lock fails 2 tests; removing the tenant lock fails 2; removing the share lock fails the interleaving test.
- End to end:
  - `e2e/plan.spec.ts`: alice sees the plan and usage through the whole local stack;
  - `test/plan-panel.test.tsx` covers the panel's unlimited, unlabelled and failed states.
- Also run: `pnpm verify`, `test:integration` for the service, `web:e2e` (15 passed), `copy:drill`, and `images:scan` (the entitlement image passes: 0 CRITICAL, 3 HIGH in busybox as for the others).

**Decisions** (ADR 0019; recommended options, taken without asking as instructed)

- Plans as code, not data.
- Plans change only through the operator CLI; the tenant's users cannot choose their own plan.
- Gauge and monthly counter as the two kinds of meter.
- Recordings are all or nothing.
- Decisions are made in the domain under row locks: tenant row first (shared for recordings), then the counter.
- Members are counted by delta, not by recount.
- Entitlement data is control-plane data in the service's own database.
- The contract lives in `@workspace/contracts` before it has consumers (audit and notifications are next).

**Reviews**

- First round: no critical or high findings.
  - Database and security, both medium: the plan was read without a lock. Fixed with a share lock and two interleaving tests.
  - Database, medium: the members recount cost O(members). Fixed with a delta.
  - Architecture, medium:
    - downgrades published no `limit.reached`; fixed;
    - members without the read permission saw an error panel; it is hidden now.
  - Tests, medium:
    - the membership handlers had no tests;
    - the panel's failure state had no test;
    - `getFeature` had no access test;
    - the HTTP tests depended on their order.

    All fixed.

  - Lows: fixed (typed decisions, the lock-order check in the in-memory writer, the key order, the overflow bound, test names and assertions), or recorded as deferred below.
- Re-reviews: no critical or high finding; every fix confirmed.
  - Architecture, 3 low, fixed: the plan-change rule moved into the domain (`planChangeReachedLimit`) with a test for a limit reached before the downgrade; a test of the 403 mapping in the web app.
  - Database, 1 medium, fixed: the first interleaving test blocked on the insert, not on the share lock; the operator now holds only the row lock while the recording waits. Both interleaving tests now fail on their own when only the share lock is removed.
  - Database, 2 low, recorded in ADR 0019: the share lock's MultiXact cost under load, and the retention of memberships.

**Deferred**

- Service identities. Until then, holders of `entitlement.usage.record` (every owner) can use up their own tenant's quota (ADR 0019, known limitation).
- An actor on `plan.changed` (an optional v1 field), a database role for plan changes, and a check that the tenant exists: with the admin console.
- Enforcing the members limit before tenancy adds a member: when members can be invited.
- A backfill of the members gauge for tenants made before this stage.
- Retention of old memberships and counters.
- Features are information only until their owning service asks.

## Stage 13: audit records (2026-12-19)

**What changed**

- `services/audit`, made with `pnpm service:new` from the template; the notes slice and the placement migration were removed:
  - one consumer (`audit.events`) for every foundation event, version 1. Each is checked against its contract in `@workspace/contracts`; a mismatch goes to the dead-letter queue;
  - `audit_records`, append-only:
    - the migration revokes `UPDATE`, `DELETE` and `TRUNCATE` from the app role;
    - triggers refuse those operations for every role;
    - a trigger stamps `recorded_at` on every insert, and a `CHECK` keeps it to milliseconds;
  - a start-up and readiness check (`appendOnly`). It verifies the privileges, the triggers' definitions and function bodies, and the `CHECK`, so a migration that lifts a safeguard stops the service;
  - `GET /tenants/{id}/audit-records?limit=&cursor=`, newest first, with an opaque cursor, needing `audit.records.read`;
  - control-plane data: one database, no placement consumer, no outbox relay.
- `@workspace/contracts`: permission `audit.records.read` (the generated `audit.notes.*` are gone).
- `@workspace/db`: `databaseUnavailable` is exported, for the audit service's start-up check.
- `apps/web`:
  - an Activity panel on the tenant page (ten latest records, labels per event type, the most telling payload field);
  - `panelState` for the plan and activity panels;
  - new required `AUDIT_URL`;
  - next-intl's time zone is `UTC`, and times are labelled with it.
- `web:dev|web:e2e` start the audit service (port `portBase+404`).

**Acceptance criteria and their tests**

- Every event recorded once, with its subject:
  - `test/audit-handlers.test.ts`: the audited list equals the contract catalogs; every event type with payload and subject; payloads outside the contract refused permanently before anything is appended; lowercase ids; redelivery;
  - integration: a redelivery is recorded once, and the same event id is recorded once in each of two tenants;
  - the image test: events published by the tenancy and access broker users are recorded by the running image. A malformed event goes to `audit.events.dlq` as a permanent error on its first attempt, and is never recorded.
- Append-only:
  - integration: the app role gets "permission denied", and the owner gets the triggers' error;
  - the recording time is the database's, for backdated and future values;
  - the `CHECK` holds without the stamp trigger;
  - the start-up check reports, one case each:
    - a disabled trigger;
    - a privilege granted back on the table or on a column;
    - a trigger made again for fewer operations;
    - a trigger function made harmless;
    - a dropped `CHECK`.
- Tenant isolation: `rowSecurityProblems`, cross-tenant reads, and inserts into another tenant refused.
- Read API:
  - unit and HTTP tests: newest first; paging until the last page; page sizes 1, 50 (the default) and 100; 400 for bad cursors, limits and parameters; 401 before asking the access service; 403 by default and in another tenant; 503 when there is no decision;
  - integration: paging across a page boundary inside records of one millisecond matches the database order. The keyset query is an index condition (EXPLAIN).
- Web: labels for every contract event, times in UTC, empty and failure states, 403 hides the panel, a malformed answer fails.
- End to end: `e2e/activity.spec.ts`. Deleting a role in North shows its `access.role.changed.v1` record in North's activity, and not in South's, whose panel did load.
- Mutations, each seen failing its test:
  - no REVOKE (privilege test);
  - no triggers (owner test);
  - a cursor on `recorded_at` alone (tie test).
- Also run:
  - `pnpm verify`;
  - `test:integration` for the audit service and `@workspace/db`;
  - `web:e2e` (16 passed);
  - `copy:drill`;
  - `images:scan`: the audit image passes with 0 CRITICAL and the same 3 HIGH in busybox as the other images.

**Decisions** (ADR 0020; recommended options, taken without asking as instructed)

- One audit service that consumes the events, not an audit table in every service.
- An explicit list of every foundation event, version 1, kept equal to the contract catalogs by a test.
- A payload outside its contract is dead-lettered, not recorded.
- Append-only in the database: privileges and triggers, checked at start-up and in readiness.
- The database stamps the recording time.
- Control-plane data in one database.
- Cursor paging on `(recorded_at, event_id)`, with an opaque cursor, not a global sequence (which would leak other tenants' activity).
- Times in the web app in UTC (extends ADR 0016).

**Reviews**

- First round: no critical or high findings.
  - Database, 3 medium:
    - the app role could set `recorded_at`; fixed with the stamp trigger;
    - nothing noticed a lifted safeguard, and the ADR overstated the guarantee; fixed with the check and corrected wording;
    - the tie test was not deterministic; rewritten.
  - Security, 2 medium:
    - the owner can disable triggers; the wording was corrected and the check added;
    - a compromised service can take another event's id through the shared inbox; recorded as a known limitation, see Deferred. The re-review rated it low.
  - Tests, 4 medium:
    - the tie test;
    - the South check in the e2e test could pass on a failed load;
    - the page wiring was untested (now `panelState`);
    - no test of refusal through the real consumer (now in the image test).

    All fixed.

  - Architecture, 1 medium: dead-lettered audit events are lasting gaps. Recorded as a known limitation.
  - Lows: fixed (page sizes 1 and 100, labels for every event, the same id in two tenants, the appender not reached on refusal, a malformed web answer, `PageSizeError` mapped to 400, `ReceivedFact` derived from `AuditRecord`, template comments, the ADR 0016 link, the ordering note, lowercase ids, cursor precision, the index plan test), or recorded below.
- Re-reviews:
  - Architecture and security: every fix confirmed; only lows. Applied: the start-up check refuses on errors other than an unreachable database, the logger type, the qualified table name, and column privileges.
  - Database, 1 medium: the check looked only at trigger names. Fixed: exact trigger definitions and function body hashes, the `CHECK`, and column privileges.
  - Tests, 2 medium: the tie test's retry loop, and a race on the dead-letter queue. Fixed.
- Final re-reviews (database, tests): every fix confirmed; no critical, high or medium finding. Lows applied: the check also reports unexpected triggers and a role that may set `session_replication_role`, and the `CHECK` test uses parameters. Optional notes left as they are: status assertions for 500 and 503 in the web client test; function names in the trigger definitions are unqualified, so a copy that changes the app role's `search_path` refuses to start (the safe side).
- No reviewer was cut off by a limit.

**Deferred**

- An actor on events: an envelope change for every service (ADR 0020).
- Richer audit facts, such as role creation and assignment details: new event versions of their services.
- Retention, purge and erasure of subjects.
- Detecting changes by the owner itself (a hash chain, or digests kept outside the service).
- Keying the inbox on the event type too (`@workspace/messaging`, every consumer), against reused event ids.
- An operator path to record a dead-lettered audit event after inspection.
- An e2e test of the hidden panel, once the realm has a member without `audit.records.read`.
- A backfill for events published before the audit service ran.

## Stage 14: notifications (2026-12-19)

**What changed**

- `services/notification`, made with `pnpm service:new` from the template; the notes slice and the placement migration were removed:
  - one consumer (`notification.events`) for `entitlement.plan.changed.v1`, `entitlement.limit.reached.v1`, `tenancy.member.added.v1` and `tenancy.member.removed.v1`, each checked against its contract; a mismatch goes to the dead-letter queue;
  - kinds `plan-changed` and `limit-reached`, with templates in code for every web app language (en, de);
  - `GET /tenants/{id}/notifications`, and `GET|PUT|DELETE /tenants/{id}/email-subscription`, all needing `notification.notifications.read`. The address is the verified one of the caller's token, never a value of the body;
  - `email_deliveries` with their state: queued in the event's transaction, sent by a dispatcher in rounds over SMTP (nodemailer 10.6.7), retried after 30 s doubling, failed after 5 attempts;
  - membership by the tenancy service's versions (`memberships`): a removal ends the subscription and refuses a new one until a later `member.added`;
  - SMTP requires TLS unless `SMTP_REQUIRE_TLS=false` (local Mailpit only); `EMAIL_FROM` is required;
  - control-plane data: one database, no placement consumer, no outbox relay.
- `@workspace/auth`: `Principal.email`, set only when `email_verified` is true and the address is well formed.
- `@workspace/contracts`: permission `notification.notifications.read` (the generated notes permissions are gone).
- `@workspace/web-core`: the API client gains PUT.
- `@workspace/testing`: `startTestMailpit`, `readMailpit` and `listMailpit`.
- `apps/web`: a Notifications panel on the tenant page (ten latest, hidden on 403) with a switch to start or stop the emails, through `/api/tenants/{slug}/email-subscription`; new required `NOTIFICATION_URL`.
- Tooling:
  - `web:dev|web:e2e` start the notification service (port `portBase+405`) with its mail going to the local Mailpit;
  - `web:e2e` passes the tests the provisioned tenants' ids;
  - `tooling/scripts/src/web/e2e-operator.ts` runs the entitlement CLI for the tests, with the entitlement app role read from `.env` by itself.

**Acceptance criteria and their tests**

- A service from the template, fed by events:
  - `test/notification-handlers.test.ts`: the handled events, each kind's facts, the event's tenant and transaction, redelivery, payloads outside the contract refused permanently;
  - the image test: events published by the entitlement and tenancy broker users reach the running image; a malformed event goes to `notification.events.dlq`.
- Templates: every kind in every language (a type and a test), line breaks and bidirectional controls kept out of subjects, the languages equal to the web app's (two tests).
- Email first, at the verified address:
  - `@workspace/auth` unit and Keycloak integration tests: the verified claim, and nothing for an unverified or malformed one;
  - HTTP tests: the address never from the body, 422 without a verified address, 403 for a recorded removal, 400 for bad names and languages, deny by default;
  - the SMTP sender against Mailpit: plain text, non-ASCII subject, a timeout with its code, and a refusal when TLS is required and not offered.
- Delivery state:
  - unit: sent once, retries at 1, 2, 4 and 8 × 30 s, failed after 5, batch size, a template that throws failed at once, one failing attempt not holding up the round;
  - integration: the same against PostgreSQL, an unreadable stored notification failed at once, and two dispatchers never sending one email twice (`SKIP LOCKED`).
- Subscriptions end correctly:
  - unit and integration: unsubscribe and removal drop pending emails and keep sent ones, in one tenant only; late events by version change nothing; a removed member is refused until added again;
  - integration races, each paused at the critical point: a removal during a subscribe (both orders) and an unsubscribe during an event that queues emails.
- Tenant isolation: `rowSecurityProblems`, cross-tenant reads and writes refused on every table, the dispatcher setting reading deliveries only, nothing inside a tenant transaction, and no writes.
- Web app: unit tests of the panel (texts, escaping, unknown kinds, the 422 and other failure messages) and of the BFF calls (the language only, a sanitised tenant name).
- End to end (`e2e/notifications.spec.ts`):
  - bob subscribes on the page; an operator changes West's plan; a new email (by Mailpit id) arrives and the page lists the change; bob unsubscribes, also when a step failed;
  - the BFF route refuses another Origin, a form, an address in the body, an unknown language, a foreign or unknown tenant, and no session.
- Mutations, each seen failing its test:
  - no `SKIP LOCKED` (two dispatchers);
  - no dispatcher SELECT policy (5 tests);
  - no `FOR KEY SHARE` (unsubscribe race);
  - no `FOR SHARE` (removal during subscribe).
- Also run:
  - `pnpm verify`;
  - unit: notification 81, web 112, auth, web-core and tooling;
  - `test:integration` for the notification service (42) and `@workspace/auth` (8);
  - `web:e2e` (18 passed);
  - `copy:drill`, `secrets:scan`;
  - `images:scan`: the notification image passes with 0 CRITICAL.

**Decisions** (ADR 0021; recommended options, taken without asking as instructed)

- A notification service that consumes the events, with kinds and templates as code.
- Email to members who ask, at the verified address of their token; not to every member through Keycloak's admin API.
- The permission is checked when subscribing; the dispatcher has no caller's token.
- Delivery state in the database, at least once, with backoff; a cross-tenant read for the dispatcher through its own setting, as for the outbox relay.
- Membership by the tenancy service's versions (ADR 0015), not by clocks.
- SMTP with TLS required; `EMAIL_FROM` required.
- The tenant name from the BFF (the tenancy API), sanitised; a read model is rejected until tenancy publishes names.
- The tests' operator action in tooling, so the tests hold no database password.
- The review changes are a second migration (`1767000000000_membership-versions.sql`), because the first one had been applied to a local database during the e2e run.

**Reviews**

- First round (security, architecture, database, tests): no critical findings.
  - Tests, 2 high, both fixed:
    - the BFF route had no end-to-end refusal tests (now a second e2e test);
    - the PostgreSQL tests depended on each other's rows through the cross-tenant queue (now `queueOf` per test).
  - Medium, all fixed:
    - security, architecture and database: removal compared two services' clocks; with skew an ex-member kept getting emails and could not unsubscribe. Now membership versions (ADR 0015), with tombstones, a refused subscribe, and both race orders tested;
    - security: STARTTLS was optional. Now TLS is required, a login without TLS and URL options are refused, and `EMAIL_FROM` is required;
    - architecture: the e2e spec held the entitlement database URL and knew the entitlement CLI. Now tooling's e2e operator;
    - architecture: the tenant-name alternatives and the rename consequence were not recorded;
    - database: one unreadable or unrenderable delivery stalled every round; notify could race an unsubscribe; no lock timeouts;
    - tests: the image member test depended on the test before it and on host vs container clocks; there were no cross-tenant removal or unsubscribe tests and no backoff assertions. The publisher-check test was not added: `@workspace/messaging` already dead-letters untrusted publishers (the re-review agreed).
  - Lows: fixed or recorded in ADR 0021. Among them:
    - tenant-id filters in the dispatcher's queries;
    - the dispatcher policy only outside a tenant transaction;
    - an address check on deliveries and autovacuum settings;
    - format characters dropped from names and subjects;
    - shared Mailpit parsing;
    - locale equality tests;
    - Mailpit ids compared and a cleanup in `finally` in e2e;
    - the 422 message test.
- Re-reviews, all four: every first-round finding confirmed fixed; no critical or high.
  - Database, 1 new medium: a slow SMTP send held a delivery's lock, so a removal could time out until its event was dead-lettered. Fixed:
    - deletes skip the email being sent (`SKIP LOCKED`);
    - the dispatcher drops an email due again without a subscription;
    - an index for those deletes;
    - an integration test that holds a send open during a removal.

    Confirmed fixed by a further database check. Each fix was seen failing its test under mutation.

  - Minors applied: a password-only SMTP login without TLS is refused; `ETLS` is asserted for the refused STARTTLS; all `\p{Cf}` characters are dropped; more e2e route branches (DELETE 404, 413); the e2e refusal test starts from a known state; bob's address is checked absent from the logs; a clear error when the web messages folder is missing.
  - Minors recorded in ADR 0021: retention of membership rows, failed database attempts keeping a place in rounds, the `FOR KEY SHARE` cost for large tenants, `NOT VALID` for checks on populated tables, the lock-timeout window, and a retry after an unsubscribe and re-subscribe during a failed send.
- No reviewer was cut off by a limit.

**Deferred**

- Re-checking the permission on `access.role.changed.v1` with a service identity, or subscriptions that expire.
- Retention of notifications, deliveries and membership rows.
- An operator view of failed deliveries, and an alert on them.
- A signed one-click unsubscribe link (RFC 8058), with a real mail provider.
- Notifications to one person, once events carry what they need.
- Tenant names from tenancy events and a rename event.
- A claim with a lease instead of the lock held during the send; per-tenant fairness of rounds.
- Tying a delivery to its subscription's generation.
- Keying the inbox on the event type too (`@workspace/messaging`, every consumer), as in Stage 13.

## Stage 15: service template in the editor (2026-12-24)

**What changed**

- Diagnosis: the editor's errors in `tooling/service-template` (`@workspace/tsconfig/node.json` not found, `Cannot find module` for `zod` and `@workspace/*`) appear only in the editor. The template is not a workspace package (ADR 0007), so it has no `node_modules`. `pnpm typecheck`, `pnpm verify` and `pnpm check:template` passed before the change.
- `pnpm template:link` (`tooling/scripts/src/service/template-link.ts`): links `tooling/service-template/node_modules` to `examples/sample/node_modules` (a junction on Windows, a relative symlink elsewhere). Idempotent; replaces a wrong or dangling link; refuses a real folder; explains a missing install, a removed sample or a missing template.
- `.gitignore`: a line of its own for the link, because `node_modules/` does not match a symlink.
- `pnpm project:remove-sample` also removes the link.
- Tests in `tooling/scripts/test/template-link.test.ts` and `remove-sample.test.ts`.
- README command table; ADR 0007 amended by ADR 0022.

**Decisions** (docs/adr/0022)

- An explicit command, not a root `postinstall`: that would run in every install, including image builds, whose install stage has only the manifests.
- The template stays outside the workspace, and its `tsconfig.json` stays unchanged, so nothing editor-specific reaches a generated service.
- No new CI check: `pnpm copy:drill` already generates a service and runs `pnpm verify` on it.

**Checks**

- With the link: `tsc -p tooling/service-template/tsconfig.json` and ESLint in the template folder pass (117 errors before); `pnpm verify` and `pnpm copy:drill` pass.
- `pnpm service:new widgets`, `pnpm install`, then the new service's typecheck, lint, unit tests (32) and integration tests (23) passed; the service, its catalog block and its lockfile entries were removed again.
- The new tests fail when the real-folder guard is removed, when the renderer follows links, when the `.gitignore` line is removed and when `remove-sample` keeps the link.
- Reviewers (architecture, security, test; no database change):
  - test, high, and security, medium: `node_modules/` does not match a symlink, so on Linux and macOS the link could be committed and would break `pnpm copy:drill`. Fixed with its own `.gitignore` line and a `git check-ignore` test;
  - architecture, medium, and security, low: the ADR's second reason against a `postinstall` was wrong (`allowBuilds` covers dependencies only). Corrected;
  - lows fixed: `remove-sample` left a dangling link; the sample path was defined twice; an unused platform option; tests for a dangling link, a kept link, a missing template and a link under another name.
- Re-reviews (security, test): every finding confirmed fixed; no critical, high or medium. The test re-review's lows were done: a control showing `node_modules/` alone does not match, a real-symlink test where symlinks can be made (Linux CI; skipped on this machine), git without the developer's configuration, and a kept link checked by its timestamp.

**Deferred**

- The handbook (pull request "Docs: handbook", not merged yet) should mention `pnpm template:link` in getting-started and the command list once both are on `main`.
- Not verified by hand on Linux or macOS (this machine cannot create symlinks); the `git check-ignore` test runs there in CI.

## Stage 16: roles with several permissions, and role editing (2026-12-27)

**What changed**

- Access service:
  - `PUT /v1/tenants/{tenantId}/roles/{roleId}` edits a tenant role's name and permissions. It needs `access.roles.manage` and, as for creating and deleting, every permission of the role, before and after the edit. The body is the create body (Zod, 1–200 catalog permissions).
  - The store replaces the role only while it is the version the checks were made against (compare-and-set): 409 when it changed meanwhile or the name is taken.
  - A real change writes `access.role.changed.v1` to the outbox in the same transaction, so services forget cached decisions and audit records it. An edit that changes nothing writes no event.
  - `GET …/roles` adds `permissions`: every key of the catalog. It reaches the handler through the `Catalog` port (`permissions()`).
  - Domain: `editRole`, `sameRole`. No migration: the app role already has UPDATE, and RLS has USING and WITH CHECK.
- Web app:
  - The roles panel's create form has a checkbox per catalog permission, replacing the single select.
  - Each tenant role has an Edit action: an inline form with name, checkboxes, Save and Cancel. A refusal shows a translated message (escalation, name taken or changed meanwhile, other).
  - System roles stay badges, with no actions.
  - BFF: `PUT /api/tenants/{slug}/roles/{roleId}`, with the origin, content-type, size and Zod checks of the create. `newRoleSchema` allows 200 permissions, as the service does.
  - Messages in `en` and `de`.
- `packages/ui`: `Checkbox`, a native checkbox coloured by the theme, in the gallery and its theme and axe tests.
- `services/access/README.md`, ADR 0013 amended, ADR 0023.

**Decisions** (docs/adr/0023)

- The choice of permissions comes from the catalog (`packages/contracts/src/permissions.ts`), served by the access service. The old union of the system roles' permissions was complete only because `owner` holds everything.
- The form shows permission keys, not the catalog's English descriptions, so every locale has every text.
- A role is replaced as a whole (`PUT`), with compare-and-set. The caller must hold the old and the new permissions.
- A role that names a permission the catalog dropped can be edited, and saving removes the dropped permission.
- Accepted, as for creating and deleting: the caller's grants are read just before the write, not locked with it.

**Checks**

- Access unit tests (285), integration tests (39) against PostgreSQL, including two truly overlapping edits of which only one wins. A mutation without the compare-and-set condition fails the integration test.
- Web unit tests (125), including a render test of the panel with a system role holding less than the catalog. `pnpm ui:test` (8).
- `pnpm web:e2e`:
  - 18 of 19 pass, among them the new role editing test and the PUT checks (another site, form body, no session, another tenant, a system role).
  - The one failure is `alice picks a tenant …`. Alice's local database holds two more tenants made by hand ("Saga Deneme", "Silo Deneme"), and the test expects exactly North and South. The data was left untouched; CI starts from an empty database.
- `pnpm verify`.
- Reviewers (architecture, security, test, database): no critical findings; one high from the test review.
  - Test, high: nothing could fail if the choice went back to the union of system roles, because `owner` holds every permission. Fixed: the list comes through the `Catalog` port; the HTTP test uses the fictional catalog, and the panel test uses a system role with fewer permissions.
  - Architecture, medium: ADR 0023 wrongly said a role with a dropped permission could not be edited. Corrected, with a test.
  - Architecture, medium: ADR 0013 still called editing deferred. Corrected, along with its cache and escalation lines.
  - Test, medium: system roles staying read-only, a stale edit by permissions alone, and editing through alice's other tenant. Tests added.
  - Database, low: a test of truly overlapping edits and a deleted role in the same tenant. Added.
  - Security, low: the service README, and the check-then-write gap. README updated; the gap is recorded as accepted in ADR 0023.
  - Remaining lows done: cleanup in `finally`, unknown role id, `roles.read` without `roles.manage`, the refusal messages, tenant A unchanged after a refused cross-tenant edit, and 413 for an oversized PUT.
  - Test re-review: every finding confirmed fixed; no critical or high open.

**Deferred**

- Audit keeps only that a role changed, not its old and new contents: the event carries `{ roleId }`. A richer event would be a new version.
- The form offers the whole catalog, not only what the user holds, and the service refuses the rest (403, shown translated).

## Stage 17: members who are not owners (2026-12-27)

**What changed**

- Contracts: two new permissions, `tenancy.members.read` and `tenancy.members.manage` (the `owner` system role holds them, as it holds every permission).
- Tenancy service:
  - `GET`/`POST /tenants/{tenantId}/members` and `DELETE /tenants/{tenantId}/members/{subject}`, guarded by access decisions (`authorizeOperations`, deny by default). A member is added without a role.
  - Adding asks the entitlement service for the plan's `members` limit with the caller's token and counts the memberships under the tenant row's `FOR UPDATE` lock: 409 at the limit, 503 without an answer.
  - Removing asks the access service whether the subject still holds roles: 409 while any remain.
  - `tenancy.member.added.v1` / `removed.v1` through the outbox, with the same version sequence as provisioning (shared helpers in `membership-events.ts`).
  - The service runs an outbox relay and a decision cache with invalidation; it needs `RABBITMQ_URL`, `ACCESS_URL` and `ENTITLEMENT_URL` (local services and image test updated). A 503's reason is logged.
- Web app:
  - The tenant page has a members panel: the members with their tenant-wide role, add (user ID and role), change role, remove. Shown only to users with `tenancy.members.read` and `access.assignments.read`.
  - BFF routes `/api/tenants/{slug}/members` and `…/members/{subject}` with the origin, content-type, size and Zod checks of the roles routes.
  - Add: membership in tenancy, then the role through access; when access refuses the role, the membership is taken back. Change: the new role first, then the old ones; members only (404 otherwise). Remove: every assignment (the owner role last), then the membership.
  - The account page shows the user's ID, which is how a member is named.
  - Messages in `en` and `de`; the change and remove buttons' accessible names start with their visible text.
- ADR 0024; ADR 0013, 0015 and 0019 amended; tenancy README; the entitlement gauge's comment.
- `e2e/observability.spec.ts`: the Prometheus test now waits for its own 401 to be exported instead of checking once (it passed only while earlier tests were slow enough).

**Decisions** (docs/adr/0024)

- Tenancy owns the members API; roles stay with access, so its rules (no escalation, last owner) apply unchanged.
- Members are named by user ID. Invites by email are deferred: there is no user directory. Any valid subject is accepted, except `.` and `..`, which could never be removed again.
- The member limit is asked of entitlement at add time; no copy of the plan in tenancy.
- Membership and roles are kept consistent by the BFF's order of calls, with a compensation on add, not by a saga: each step is a request the user waits for.
- Accepted race: a role given between removal's check and its delete is dropped by `member.removed` without access's rules, in the worst case the last owner. Closing it (a new removal event version, or memberships checked in access) is deferred. Closed in Stage 24 (docs/adr/0031).

**Checks**

- Tenancy unit tests (95) and integration tests (45). A deterministic test that an add waits for the tenant lock fails when `FOR UPDATE` is removed (checked).
- Web unit tests (147, among them the BFF's order of calls and compensation, the panel with missing messages failing the render), integration tests (20). Access integration tests (39).
- `pnpm web:e2e`: 22 of 23 pass, among them four new member tests: bob added with a role of North's own, refused the rest, an edit of the role reaching the entitlement service's cache within seconds, the members gauge following add and remove, role change, last owner kept, removal; bob with member management unable to add an owner, promote himself or remove alice; the free plan refusing a fourth member; the routes' origin and body checks. The one failure is still `alice picks a tenant …`, from the two hand-made local tenants ("Saga Deneme", "Silo Deneme"), left untouched.
- `pnpm verify`.
- Reviewers (architecture, security, test, database): no critical or high findings.
  - Security M1 / architecture / database medium: the removal race. Recorded in ADR 0024 with the last-owner case; fix deferred.
  - Security M2 / architecture low: the role change gave roles to non-members, and ADR 0024 claimed every route checks memberships. The BFF now checks membership (404); the ADR is corrected.
  - Architecture medium / security low: partial removal. The owner role is taken last; partial outcomes and the 500-assignment page are documented.
  - Security lows: dot-segment subjects refused (tenancy and BFF); the 503 reason logged; a plan without the meter means no limit (documented).
  - Test mediums: e2e tests for the limit against the real entitlement service, escalation and the real compensation, and the relay (members gauge). Lows: the deterministic lock test, 403 for refusals and inactive tenants, DELETE 400, independent event counts, the failed compensation, `membersOf` failures, `memberRoleSchema`, missing messages failing the panel test, browser contexts closed.
  - Architecture lows: the relay wording, the README layer row, the entitlement comment.

**Deferred**

- Invites by email; checking that a subject is a real user.
- Memberships checked in access decisions, and a removal event that keeps the last owner.
- Following `hasMore` past 500 assignments.

## Stage 18: the page frame (2026-12-27)

**What changed**

- `packages/ui`: `Header`, `Sidebar` (a named `nav`, hidden when collapsed), `SidebarHeading`, `NavLink` (`aria-current`) and `SkipLink`, styled only from tokens, in the theme gallery.
- Web app:
  - Every page has the same frame (`app/layout.tsx`): "Skip to content", a header with the menu button, the app's name, the language switcher and signing in (link to `/auth/login`) or out (form to `/auth/logout`), the sidebar, and the page.
  - The sidebar links to home, the account, and the shown tenant (else the first): its page and its `#roles` and `#members` panels. A viewer who may not see the members gets a card saying so, so the anchor always exists.
  - Collapsing is remembered per browser in `__Host-<project>-sidebar`, written by the browser and read by the server, so the page renders in the right state.
  - Language: `POST /preferences/locale` (our Origin, form-encoded, Zod-checked, `safeReturnTo`) sets the HttpOnly `__Host-<project>-locale`; the locale is that cookie's, else `Accept-Language`.
  - The home page: a welcome, the viewer's tenants (with a message when tenancy does not answer), and three placeholder cards.
  - The account page's own sign-out button moved into the header; `myTenants` is cached per render so layout and page share it.
  - Messages in `en` and `de`.
- ADR 0025; ADR 0016 amended; `packages/ui` README.

**Decisions** (docs/adr/0025)

- "Per viewer" is per browser: the two choices are cookies apart from the session, kept after signing out, with no user data.
- The language switcher is a plain form, so it works without JavaScript; it returns to the path only.
- Roles and members are anchors on the tenant page, not new pages.
- Below `md` the sidebar sits above the content; one layout for all widths.

**Checks**

- `pnpm ui:test` (8): the new components with both themes, and axe.
- Web unit tests (162): the locale choice, the navigation, the frame's first render.
- `pnpm web:e2e`: 28 of 29 pass, among them six new layout tests:
  - axe and the skip link;
  - collapsing by mouse, Tab, Enter and Space, remembered after a reload, out of the tab order while collapsed;
  - the language switched and back, and the route refusing other sites, missing Origin, JSON, unknown languages and foreign return paths;
  - the sidebar's links, no token in any page or RSC answer or script-readable cookie, and the preferences kept after signing out;
  - 360 px without sideways scrolling.

  The one failure is still `alice picks a tenant …` (the two hand-made local tenants).

- In one run, the long members test passed the 30 s default once; every step had passed (the page snapshot shows the cleanup done). It now has 90 s. The cause was not found; the next runs took 8.5 s.
- `pnpm verify`.
- Reviewers (architecture, security, test, database): no critical or high findings.
  - Architecture and test medium: the sidebar linked to `#members` for viewers without the panel. Fixed with the card, and an e2e check that every sidebar anchor exists for bob.
  - Test medium: no test that the frame keeps tokens out of the browser. Added.
  - Security lows: the route now parses with Zod and takes form bodies only.
  - Database low: the layout asked tenancy again on pages that ask anyway. `myTenants` is wrapped in React's `cache` (sharing is unverified by a test).
  - Architecture lows: the ADR's cost and soft-navigation wording, ADR 0016's locale line, the `session.ts` comment, the path-only return, a comment on the project name's source, and a failure message on the home page.
  - Test lows: Tab reaching the menu, Space, the cookie value read back, apart from the session cookies, missing Origin and missing locale, the placeholder badges, attribute-order-free asserts, the trailing slash and slug encoding, the preferences after signing out. Not covered: the sidebar when tenancy does not answer.

**Deferred**

- A `next/link` variant of `NavLink`; the query string kept when the language changes; a test that counts the tenancy requests of a page.

## Stage 19: the login screen (2026-12-27)

**What changed**

- A Keycloak login theme `app` (`infra/keycloak/themes/app/login`):
  - it extends `keycloak.v2` and adds one stylesheet after Keycloak's; no template is copied;
  - the stylesheet is generated from `tokens.json` (`keycloakLoginCss` in `packages/design-tokens`, `pnpm keycloak:theme`): the app's variables, with PatternFly's pointed at them;
  - a logo area: a placeholder SVG used as a mask in the primary colour, above the realm's name;
  - English and German, with the same keys in both message files.
- The realm selects the theme and offers `en` and `de` (default `en`); Compose mounts the themes read-only. The test Keycloak copies them.
- The BFF passes the app's language (the language cookie, else `Accept-Language`) as `ui_locales`, so the login page speaks the language the viewer was reading.
- `pnpm infra:up` applies the realm file's theme and language settings, and only those, to an existing realm with Keycloak's admin CLI. Keycloak's import skips a realm that exists ("Import skipped" in its log), so without this an existing machine would never see the theme. The `compose` helper now pipes stdin when it is given input.
- Passwords are still typed on Keycloak's page; the web app has no password form and uses no password grant.
- ADR 0026; ADR 0005 amended; `packages/design-tokens` README.

**Decisions** (docs/adr/0026)

- Extend `keycloak.v2` and restyle it through PatternFly's variables, instead of copying templates: Keycloak upgrades keep their fixes to the form.
- The stylesheet is generated and committed. The infrastructure needs no build step, and a test fails when the stylesheet is out of date.
- The logo is a mask in the primary colour, so a change of the theme file recolours it too; a product replaces the SVG.
- The app's language reaches Keycloak through the OpenID Connect `ui_locales` parameter. A language the realm does not offer falls back to English.
- Existing realms get only the four look settings through the admin CLI. The password goes through `KC_CLI_PASSWORD`, and the CLI's token file is deleted. Nothing else changes, and no data is deleted.

**Checks**

- Unit tests:
  - the generator: every token present, only its own variables used, it follows a changed token, the committed file is current;
  - static checks of the theme, realm, Compose mount and languages;
  - the realm settings that `infra:up` applies.
- Web integration tests (24) against a real Keycloak:
  - the theme's stylesheet comes after Keycloak's, and its logo is served;
  - English and German titles for `ui_locales`, with English as the fallback;
  - signing in through the themed form.

  Without `loginTheme` in the realm, two of them fail (checked).

- `pnpm infra:up` on this machine's existing realm: theme, languages and default applied (read back with the admin CLI); a second run is idempotent.
- `pnpm web:e2e`: 30 of 31 pass, among them the two new login-theme tests:
  - the computed colours of page, button text and background, and logo match the theme file;
  - the app switched to German gives a German login page, and the sign-in completes.

  The one failure is still `alice picks a tenant …` (the two hand-made local tenants).

- `pnpm infra:test`: the running Keycloak serves the theme in German, and a realm drifted to "before Stage 19" (no theme, English only) gets the four settings back from `infra:up` with every other setting unchanged; a second run changes nothing, and an unknown realm fails.
- `pnpm test:integration`: everything passes. One RabbitMQ test in `packages/messaging` hit its 60 s timeout once while the e2e run and the reviewers loaded the machine; run alone, it passed (25 of 25). Messaging is unchanged in this stage.
- `pnpm verify`.
- Reviewers (architecture, security, test, database):
  - Test high: no test that the `web` client refuses the password grant. Added (Keycloak answers `unauthorized_client`).
  - Test high: no test that the password is typed on Keycloak's origin, or that the app has no password field. Added to the e2e test, for `/` signed out, and for `/account` and `/` signed in.
  - Test medium: the `infra:up` step never ran in a test (a fresh import already has the theme). Added the drift test above; `applyRealmLook` moved into `keycloak-realm.ts` for it.
  - Test lows:
    - error messages are named in the refusal tests;
    - colours that Keycloak shares with the theme are now backed by the card border and the font;
    - a comment says why the titles prove the theme's own texts;
    - a test that `ui_locales` is absent without a language;
    - a clear failure for a message line without `=`.
  - Architecture lows:
    - `keycloakLoginCss` is no longer exported from the package index;
    - the ADR says that the theme's directory name `app` is fixed and that only `infra:up` applies the settings.
  - Architecture and database lows: the ADR says the realm file wins over settings changed by hand in the admin console.
  - Test re-check of the fixes: all resolved. One new medium: the drift never showed that the login theme had changed. It now drifts to Keycloak's `base` theme and asserts the drift before restoring. One new low: a unit test now checks that `infra:up` runs the step after the containers start and exits when it fails.
  - Security lows:
    - the ADR says why the bootstrap admin is used (local only, on purpose);
    - the older `local-dev-cli` password-grant client of the local realm is unchanged and recorded.
- The `members.spec` plan-limit test timed out at the 30 s default once (a page snapshot shows it mid-way); it does many requests plus a clean-up and now has 90 s like the other long members test.

**Deferred**

- Themes for the account console, the admin console and emails; a dark variant (the theme file has one set of colours).

## Stage 20: error reporting with Sentry (2026-12-27)

**What changed**

- `packages/error-reporting` (new; `@sentry/node`, `@sentry/browser` and `@sentry/core` 11.29.0):
  - configuration from `SENTRY_DSN`, `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE`. Without a DSN nothing starts and nothing is sent;
  - `scrubEvent` rebuilds every event from an allowlist, with texts redacted by `@workspace/logger/redact`. The only tags are `service`, `tenant_id` and `request_id`;
  - errors only: no Sentry tracing, no default integrations, no breadcrumbs, every kind of data collection off.
- Services: the telemetry preload starts error reporting, and `shutdownTelemetry` flushes it. The error handler of `@workspace/http` reports 5xx with the request id, and with the tenant id once the permission guard has authorized it. Uncaught exceptions and unhandled rejections are reported, and still end the process.
- Web app:
  - the server reports through `onRequestError`, started with the web telemetry and flushed by its shutdown. Unhandled rejections are reported and the server goes on, as Next.js does;
  - the browser reports through a client component that the layout renders only with a DSN. The SDK loads only then;
  - the CSP's `connect-src` gains the DSN's origin.
- Local scripts:
  - `web:dev`/`web:start` pass the env file's `SENTRY_*` values (all keys, empty when absent);
  - `web:e2e` starts a fake Sentry on 127.0.0.1 and points every process at it;
  - `web-cli` now waits for its child with an async spawn, so the fake server can answer.
- A dependency rule, `apps-report-errors-through-telemetry`: apps reach the Node reporter only through `@workspace/telemetry/web`.
- `.env.example` lists the three keys (DSN empty). ADR 0027; ADRs 0016 and 0017 amended; package README.

**Decisions** (docs/adr/0027)

- Events are built from an allowlist in `beforeSend`, not filtered against a denylist: SDK v11 collects everything by default, and a later version cannot add a field that gets through.
- Sentry reports errors only. OpenTelemetry stays the app's own: Sentry v11 sets none up unless asked.
- Unhandled rejections: `crash` for the services (the process ends, as Node ends it without a listener, `AbortError` included, which the SDK itself skips); `keep` for the web server, where Next.js logs them and goes on serving.
- The tenant id goes on an event only after a permission check for it, not as the path asked for it (the logs keep that).
- The browser gets its configuration from the server at run time (no `NEXT_PUBLIC_` value), and only when a DSN is set.
- End-to-end tests never report to a real project: a fake Sentry receives their events and the tests read it.

**Checks**

- Unit tests:
  - `packages/error-reporting` (21): the configuration, the allowlist (PostgreSQL's input values, page addresses in frames), and the real Node SDK in a child process against a fake Sentry. With every kind of secret and personal data on the scope, nothing comes through. Nothing is sent without a DSN. The process still ends on a rejection, an `AbortError` rejection or an uncaught exception, and goes on with `keep`. The payload test fails without the allowlist, the `AbortError` test without our listener (both checked);
  - `@workspace/telemetry`: a service app under the real preload with a DSN reports a 5xx with service, tenant id and request id, without the request's cookie, bearer token or body, and still exports traces. It fails without the preload's start call (checked);
  - `@workspace/http`: a 5xx is reported with tenant id and request id, a tenant no permission check authorized is left out, a 4xx is not;
  - web: the real `register` and `onRequestError` with a DSN in a child process: the error arrives with the service tag only, without the request's address or cookie, and an unhandled rejection does not end the server (fails with `crash`, checked). `onRequestError` passes the error alone; the browser's configuration is absent without a DSN; the CSP gains only the DSN's origin;
  - scripts: the env helper, the fake Sentry (it refuses broken, oversized and zip-bomb bodies, and pages cannot read what it received), and the new dependency rule.
- `pnpm test:integration`: everything passes.
- `pnpm images:scan`: no CRITICAL vulnerability with a fix. A first run failed in Trivy's database download ("cannot allocate memory") while the integration suite ran; alone it passed.
- `pnpm web:e2e`: 31 of 32 pass, among them the new error-reporting test: a rejection in a signed-in page reaches the fake Sentry with the service tag only, redacted, with `infer_ip: never`, without the session cookie or the page address and query, and `connect-src` names the fake Sentry. The observability tests pass with Sentry loaded. The one failure is still `alice picks a tenant …` (the two hand-made local tenants). In one run the members plan-limit test also timed out (a run that took 3.6 minutes instead of 2.1); it passed in the next.

**Reviews**

- Database: one low, fixed (PostgreSQL's quoted input values blanked in error texts).
- Security: one medium, fixed: with `strict`, any unhandled rejection would have ended the web server once a DSN was set (Next.js keeps serving). Lows:
  - fixed: the tenant tag only after authorization; values in `Key (…)=(…)` blanked; page addresses in frames lose query and fragment; why `sdk` must stay, with an e2e check of `infer_ip`; the fake Sentry hardened;
  - recorded in the ADR: absolute paths in Node frames; the quota (rate limits are set in the Sentry project).
- Architecture: two mediums, fixed: the dependency rule against a bundled second SDK; the flush on shutdown. Lows fixed: the browser configuration moved out of `session.ts`; the index exports only the configuration; ADRs 0017 and 0027 name `@workspace/telemetry/web` as the web server's only way to the reporter. One low left unverified: whether pg is still patched with Sentry loaded (http and express are, by test).
- Tests: one high, fixed: no test showed a web server error reaching Sentry (now the real instrumentation in a child process). Mediums fixed: the services' wiring under the preload; the browser without a DSN; the page-address check (now a unit test, since frames of code run by the test have no address). Lows fixed: clearer event-count assertions, the uncaught-exception payload, exact contexts in `@workspace/http`.
- Re-checks (tests, security): every finding fixed or recorded, nothing new above low. Two lows fixed: a bracketed value containing `)` is blanked whole; the fixtures wait for the rejection event instead of a fixed 200 ms.
- `pnpm verify`.
- CI's secret scan found the fictional JWT in `scrub.test.ts` (gitleaks `jwt` rule). It is marked `gitleaks:allow` now, and its published commit is listed in `.gitleaksignore`, as the file says (no history rewrite). `pnpm secrets:scan` passes.

**For the user**

- Create the Sentry project, then run `pnpm env:init` (it adds the new keys, empty) and set `SENTRY_DSN` in `.env`; `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE` are optional. `pnpm web:dev` then reports.

**Deferred**

- Tenant and request ids on the web app's events; reports from messaging handlers and the outbox relay (they retry and log); source map upload; relative paths in Node frames; sampling or a rate limit in the reporter.

## Handbook (2026-12-27)

**What changed**

- A handbook in `docs/`: getting started, running and checking, architecture, using the foundation, glossary, and an index of the ADRs (through 0027) and the stage log. `README.md` and `CLAUDE.md` point to it.
- Written at Stage 14 and brought up to Stage 20 before merging: role editing and members (ADRs 0023, 0024), the page frame and the language cookie (0025), the login theme applied by `infra:up` (0026), Sentry and its `SENTRY_*` keys (0027), and the deferred table without the items those stages did.

**Decisions**

- The handbook summarizes and links to the ADRs; the ADRs stay the source of truth.

**Checks**

- `pnpm verify` passed. Four read-only reviewers checked the first version against the code (one high, the notification service's locales, fixed) and the update again.

**Reviews of the update** (no critical or high finding)

- Architecture, mediums: tenancy also forgets cached decisions on access events; `template:link` and `keycloak:theme` were missing from the command list (this also closes the Stage 15 deferred item); the user id is on the account page since Stage 17, so the admin-console hint is gone. Lows: the error-reporting boundary and its dependency rule worded precisely, its README listed, ADRs 0023 and 0024 linked on the service rows, the email theme and the web events' ids in the deferred table, the login theme in "what runs automatically".
- Tests, medium: the same missing commands. Lows: the `infra:test` description, the login theme's files as steps of "Add a locale", theme generation before `next build` too.
- Security, lows: which events carry which tags (the tenant only after the permission check; web events the service only); the two form routes and their `Origin` check; services check assignments, not memberships; member management needs the member permissions, not the owner role; Node frame paths; the public DSN and rate limits in the Sentry project; `.env` named for `SENTRY_DSN`.
- Database, medium: the migration runner refuses `SET LOCAL ROLE`, which the guide seemed to allow. Fixed.
- Not taken (lows outside what Stages 15 to 20 changed, recorded for a later docs pass): the `app.provisioning` policy in the list of exceptions, cross-tenant indexes that lead with another column, a note on migrations of tables that hold data (5 s lock timeout, no `CONCURRENTLY`), the migration history's table without row-level security, the full list of packages with integration tests.
- `apps/web/AGENTS.md`, which `next dev` generates, stays uncommitted on purpose.

**Deferred**

- Not verified: exemplar links in Grafana, the Grafana dashboard behind its login, the 8 GB Docker memory figure.
- The lows listed under "Not taken" above.

## Stage 21: optional export to Grafana Cloud (2026-12-28)

**What changed**

- `infra/otel-collector/grafana-cloud.yaml` (new): a `basic_auth/grafana_cloud` extension and an `otlphttp/grafana_cloud` exporter, added to the traces, logs and metrics pipelines next to the local exporter.
- `infra/compose.grafana-cloud.yaml` (new): gives the collector that file as its second `--config`, mounted read-only, and passes `GRAFANA_CLOUD_OTLP_ENDPOINT`, `GRAFANA_CLOUD_INSTANCE_ID` and `GRAFANA_CLOUD_API_TOKEN` to the collector only.
- `config.yaml` and `compose.yaml` are unchanged.
- `tooling/scripts`:
  - `pnpm infra:*` adds the Compose file only when all three keys have a value, from `.env` or the shell;
  - with only some keys set, a padded value, an endpoint that is not `https`, or `CI=true`, the export stays off and `infra:up` stops with a message naming the keys. `down`, `reset` and `logs` still work;
  - `infra:up` prints "Grafana Cloud export on" or "off";
  - `check:secret-sources` knows external secrets (`EXTERNAL_SECRETS`), which must be empty in `.env.example`. It reads every `infra/compose*.yaml`, and requires every secret-named setting of the collector configurations to be `${env:NAME}`.
- `.env.example`: the three keys, empty, with where to find their values.
- `@workspace/testing` exports `readComposeService`, `findRepositoryRoot` and `pinRyukImage`. Their second user is the new integration test in `@workspace/telemetry` (`pnpm test:integration`).
- ADR 0028; ADRs 0005, 0017 and 0018 amended. Handbook:
  - a "Grafana Cloud (optional)" section in running-and-checking;
  - lines in the architecture, getting-started and using-the-foundation pages;
  - the ADR index.

**Decisions**

- The switch is at the collector: services and the web app still send to the local collector only, and the local pipelines are unchanged.
- The second collector file names the local exporter again in every pipeline. A list in a later `--config` replaces the earlier one (checked with the pinned image, not stated in the collector's docs).
- `basic_auth`, the extension's current name; `basicauth` is a deprecated alias.
- Not in CI: the workflows use no secret but `GITHUB_TOKEN` (ADR 0018). A Grafana Cloud token in GitHub's secrets would not be read until that rule changes.
- Recommended by Grafana, not done: Alloy instead of the upstream collector.

**Checks**

- `pnpm verify` passed.
- `@workspace/telemetry` integration test (Testcontainers, the pinned collector image and the real files and command):
  - a span, a log record and a gauge reach a fake gateway that requires the fictional Basic credentials;
  - stand-ins for Tempo, Loki and Prometheus, at the names `config.yaml` uses, still receive all three;
  - with a wrong token the exporter logs the gateway's 401 and the local ends still receive;
  - with an unreachable gateway the local ends receive every round;
  - with the local exporter removed from the second file, all three fail (checked);
  - after the review rewrite, four runs in a row passed.
- `pnpm infra:test`'s new overlay test compares `docker compose config` with and without the overlay: only the collector differs, as intended. It fails with the overlay's mount target pointed at `config.yaml` (checked), and checks the mount's source.
- Unit tests:
  - the switch, `composeContext` with a temporary `.env`, and the Compose arguments;
  - both new files against the local ones;
  - the external secret and the collector-secret rule.
- `pnpm copy:drill` passed.
- On this machine, with fictional values and an unresolvable `.test` endpoint in the shell:
  - `pnpm infra:up` printed "on", and the collector logged retries for the cloud exporter;
  - `pnpm infra:test` passed 62 of 63, its observability tests among them. The one failure is the CONNECT-grant check, which also lists the silo database of a tenant left from earlier manual tests on this machine; CI starts empty. Fixed in Stage 22: the check accepts a service's roles on that service's own silo databases (65 of 65 on a clean database after `infra:reset`; not run again with leftover silo tenants; it does not check that `<service>_migrator` owns the silo database).
  - `pnpm web:e2e` passed 31 of 32, all observability tests among them (traces in Tempo, logs in Loki, metrics in Prometheus). The failure is "alice picks a tenant…", caused by the same leftover local tenants. Fixed in Stage 22: the test checks for North and South and the absence of West, not the exact list (32 of 32 on a clean database).
- Then `pnpm infra:up` without the values printed "off".

**Reviews** (no critical or high finding)

- Architecture:
  - Medium M1, fixed: a half-set export threw in every script, so `infra:down` failed too. Now only `infra:up` stops on it.
  - Medium M2, fixed: ADR 0005 is amended.
  - Lows fixed: all `infra/compose*.yaml` files are checked; secrets in the collector configurations are checked; the e2e traffic is accepted as a deliberate difference from ADR 0027.
  - Not taken: moving the integration test out of `@workspace/telemetry`. `tooling/scripts` has only the running-stack suite, and the telemetry package's suite already runs in CI's services job. Also not taken: rewording `CLAUDE.md`'s secret-sources line; the token still lives only in `.env`.
- Tests, mediums, all fixed:
  - the 401 is now matched per log line, with the unreachable case as the control;
  - a test of the unreachable gateway;
  - the Compose merge tested with `docker compose config`;
  - one log buffer per container, probe names per signal, a fresh network per test.

  A first version still matched the gateway's batches by position in its log, which interleaves between signals. It failed once in six runs, and that is what led to the per-signal probe names. Lows fixed: `composeContext` tested, the overlay's pipelines and extensions pinned, both Compose files in the repository test, padded values refused.

- Security, lows:
  - fixed: with `CI=true` and the keys set, `infra:up` refuses to start; collector configurations are checked for literal secrets;
  - documented: any local process can send through the token; `docker inspect` shows the token, so give it only write rights and an expiry.
  - The https rule holds only through `pnpm infra:*`; the overlay says never to run it by hand.
- Re-checks of the fixes (architecture, tests): every finding resolved; nothing above low.
  - Lows fixed: the CI wording (with the keys set, `infra:up` refuses to start in CI); a redundant pattern; the new mount's source; the overlay may not redefine a local component; the start check as a tested function (`assertGrafanaCloudStartable`); no quote of the resolved config when its parse fails; cleanup that survives a failed stop.
  - Kept: `grafanaCloud` stays optional in `ComposeContext`, since the existing test contexts omit it.
  - Documented in ADR 0028 and the handbook: SQL text, database and role names (silo names carry the tenant id) and error messages also leave; `tenant.id` is the requested tenant; the collector forwards what it receives.
  - Not taken: making `infra:test`'s CONNECT check accept silo databases. It is outside this stage; recorded below. Done in Stage 22.

**Stage 20, after the fact**

- In PR #24's second CI run, `examples/sample/test-integration/image.test.ts` ("migrates, starts ready under row-level security, and requires an access token") failed once with `TypeError: fetch failed` (`SocketError: other side closed`). The POST went out on the connection kept alive after `/health/ready`, and the server had closed it.
- The job passed when it was re-run, without code changes. It is recorded as a flake, most likely a keep-alive race between the test's client and the server's idle timeout. It was not reproduced, so a keep-alive problem in the service is not ruled out.

**For the person**

- Create the Grafana Cloud stack. From its OpenTelemetry tile, set `GRAFANA_CLOUD_OTLP_ENDPOINT`, `GRAFANA_CLOUD_INSTANCE_ID` and `GRAFANA_CLOUD_API_TOKEN` in `.env` (after `pnpm env:init`), then run `pnpm infra:up`.
- In GitHub secrets they would be unused: CI does not export.

**Deferred**

- Exporting from CI (needs ADR 0018's secret rule changed).
- Making the sample image test's requests independent of keep-alive.
- `infra:test`'s CONNECT check accepting the grants of silo databases (`<service>_(app|migrator)` on `<service>_<32 hex>`), so a machine with silo tenants passes. Done in Stage 22 (tested on a clean database only; see the checks above).
- A collector pipeline with its own redaction for the cloud export.
- Not verified in Stage 21: the token's access policy scopes, and an export to a real Grafana Cloud stack. Later:
  - The scopes: Stage 22 took them from Grafana's access policy documentation (ADR 0028, amended by ADR 0029). Which scopes the OpenTelemetry tile gives a token by default is still not verified.
  - The real export: Stage 22 checked it by the collector's counters (the cloud exporter sent as many spans, log records and metric points as the local ones, none failed), and Stage 23 records what the user saw in the stack's Explore: traces of `tenancy` and `web`, `tenancy`'s request-count series and `notification`'s series, and `notification`'s logs, as seen, with the token's scopes not read back.

## Stage 22: dependency updates, template versions in a catalog, delivery checks (2026-12-28)

**What changed**

- The 23 minor and patch updates of Dependabot's #25, applied on our own branch with the same versions. Among them: Next.js 16.5.3, next-intl 4.17.5, OpenTelemetry 3.2.0 / 0.303.0 and its instrumentations, testcontainers 12.2.3, Playwright 1.66.1, typescript-eslint 8.77.0, prettier 3.10.3 and turbo 2.11.17. `packages/telemetry`'s testcontainers devDependency, added in Stage 21 after #25's base, is bumped too. The Dockerfiles' `turbo@` pin follows the root (2.11.17). None was left out.
- `prefer-optional-chain` (typescript-eslint 8.76+) fixed in code in `packages/auth/src/issuer.ts` and in `packages/authz/src/config.ts`, the second case #25's CI did not reach.
- The template's outside dependencies come from pnpm's default catalog (`pnpm-workspace.yaml`). `package.json.template` and `examples/sample/package.json` name them `catalog:`, and a unit test keeps it so.
- `pnpm sentry:check` (new): `packages/error-reporting/scripts/check.ts` and `check-cli.ts` (export `./check-cli`), run by `tooling/scripts/src/web/sentry-check-cli.ts` with `sentryCheckEnv`.
- The collector exposes its own metrics on the compose network (port 8888), and Prometheus scrapes them (job `otel-collector`). An `infra:test` test checks it.
- Data-dependent tests made independent of leftovers:
  - `infra:test`'s CONNECT test accepts a service's roles on that service's own silo databases;
  - the e2e tenant switcher test checks for North and South and the absence of West, not the exact list.
- `packages/telemetry`'s export test retries a POST whose connection failed (ECONNRESET under the load of the full `test:integration` run; a status is never retried).
- ADR 0029; ADR 0028 amended (token scopes, the real export). Handbook:
  - running-and-checking: the collector's counters, the scopes, what to look for in the stack, `pnpm sentry:check`;
  - getting-started and using-the-foundation (the catalog);
  - the ADR index.
- Stage 21's log entry: a garbled line (`$1 and the handbook`) restored.

**Decisions**

- A pnpm catalog instead of a sync script: Dependabot supports pnpm workspace catalogs (GitHub changelog, 2025-02-04), so its pull requests stay green without a person. Only the ten dependencies the template shares are in it; the other packages keep their pins.
- `sentry:check` goes through the real setup (`startErrorReporting`, the scrubber) and judges by the transport's status code, not by `flush()` alone.
- Delivery to Grafana Cloud is judged by the collector's own counters, so no credential is read.

**Checks** (2026-12-28, after `pnpm infra:reset --yes`)

- `pnpm verify` passed. `pnpm images:scan` OK: 0 critical with a fix; 3 HIGH reported in the base image's busybox (CVE-2026-124747, fixed in 1.38.0-r12). `pnpm ui:test` 8/8. `pnpm copy:drill` OK, after one failure: the changeset named `@workspace/sample-service`, which the drill removes; it no longer does.
- `pnpm infra:up` printed "Grafana Cloud export on"; `infra:check` OK; `pnpm infra:test` 65/65 on the clean database, the CONNECT test included. The new counter test failed first because the counters have no `_total` suffix; fixed.
- `pnpm test:integration`: 13/13 on the third run. The first run failed once in the export test (ECONNRESET on the host's POST to the collector; 3/3 when run alone, then the retry above). The second failed once in access ("two owners removing each other": the Postgres container's connection timed out; 39/39 alone). Both are dropped host-to-container connections under load, and both were recorded as flakes.
- `pnpm web:e2e` 32/32 on the clean database, "alice picks a tenant" included. It needed `playwright install chromium` once for Playwright 1.66.1.
- Sentry: `pnpm sentry:check` printed `sent` (the project answered 2xx).
- Grafana Cloud, the collector's counters after the runs: `otlphttp/grafana_cloud` sent 17110 spans, 915 log records and 584 metric points, the same as `otlp/tempo`, `otlphttp/loki` and `otlphttp/prometheus`. There was no `send_failed` series and no error line in the collector's log. Its warnings are the deprecated `otlp`/`otlphttp` aliases and the batch processor.

**Reviews** (no critical or high finding)

- Architecture:
  - Medium, fixed: the tooling ran `packages/error-reporting/src/check-cli.ts` by path. It is now the package export `./check-cli`, which `tooling/scripts` declares as a dependency.
  - Medium, fixed: the check-only code sat in `src/`, which every service image copies. It moved to `packages/error-reporting/scripts/`.
  - Lows fixed: "Amended by" lines in ADRs 0007, 0027 and 0028; the comments of the scrape cite ADR 0029; the catalog comment no longer names only the sample; the catalog test parses the YAML; ADR 0029 notes that Dependabot moves the catalog and the other packages' pins separately.
- Tests:
  - Mediums fixed: tests for `failed: timeout` and for a malformed DSN. That case printed a stack trace before; it now prints only the error class. The CLI also ends after the result when an unanswered request would keep it alive.
  - Lows fixed: every local exporter's series is checked; the YAML is parsed; username-only URLs are refused in both URL tests; `sentryCheckEnv` is pulled out and tested.
  - Kept: the retry in the export test has no test of its own. It is test code with a documented contract.
- Re-checks of the fixes (architecture, tests): every finding resolved. Low, kept: no test of the `failed: not delivered` result, which needs a fake transport.
- Security, lows:
  - fixed: the collector's metrics level is pinned to `normal`, since `detailed` would label HTTP client metrics with the exporters' hosts;
  - kept: the child of `sentry:check` gets the rest of the shell's environment, as `web:dev` does; the Dockerfiles' `turbo@` pin (deferred).
- Database, lows, kept:
  - the CONNECT filter does not check that a silo database is owned by `<service>_migrator`;
  - service names from `compose.yaml` go into SQL and a RegExp unescaped (as before; they follow `SERVICE_NAME`).

**For the person**

- Sentry: an issue titled `Error: sentry:check test event`, tag `service=sentry-check`, the environment from `SENTRY_ENVIRONMENT` (default `local`).
- Grafana Cloud: the queries in running-and-checking → "Grafana Cloud (optional)" → "In your stack".
- Close #25 if Dependabot has not done so.

**Deferred**

- The Dockerfiles' `turbo@` pin is not seen by Dependabot; keep it in step with the root by hand.
- The deprecated collector names (`otlp`, `otlphttp`, the batch processor).
- The host-to-container connection flakes in `test:integration` under load.
- Not verified: that Dependabot's grouped update writes the catalog entry (its next run shows it); which scopes the OpenTelemetry tile gives a token by default.

## Stage 23: deleting merged stage branches, and the checks the user made (2026-12-28)

**What changed**

- The guard (`tooling/scripts/src/hooks/git-push-guard.ts`) accepts one more form: `git push origin --delete stage/<name>`, one branch, when `gh pr list` shows a merged pull request from this repository and no open one. `branch-pull-requests.ts` (new) reads that, only for this form and only after every other check passed, and fails closed. It asks for the repository `origin` points to (`--repo`), runs gh from the temporary directory without `GH_*`/`GITHUB_TOKEN` variables, with 4 s per call.
- The guard also joins lines continued with `\` or a backtick before it checks them, and refuses `git-push`, `git-send-pack`, `git-receive-pack` and `git-http-push` run directly.
- The PreToolUse hook timeout is 30 s (was 10 s).
- `.claude/settings.json`:
  - the broad deny of `git push *--delete*` gives way to narrower denies (`-d`, `--delete` first, two deletes, a Dependabot branch, `refs/…`);
  - `git push origin --delete stage/*` and `git fetch --prune` are allowed;
  - PowerShell's `--delete` deny stays.
- ADR 0030; ADR 0014 and `CLAUDE.md` amended. After each squash-merge: delete the local stage branch and `git fetch --prune`.
- The user's own checks of 2026-12-28 recorded in ADR 0027, ADR 0028 and running-and-checking. The handbook's log query for Grafana Cloud is now `{service_name="notification"}`: the one with `|= "email dispatch round"` returned no data in that window.

**Cleanup**

- Deleted on GitHub, each after `gh pr list --state all --head …` showed its merged pull request and none open, and its tip was the merged head commit:
  - `stage/3-service-template` (#4);
  - `stage/5-tenancy` (#6);
  - `stage/7-access` (#8).
- `git fetch --prune` removed 24 stale remote references (22 stage branches, 2 Dependabot branches).
- No local stage branch was left besides this stage's own. Nothing was kept on GitHub but `main`.
- Live checks of the guard: `git push origin --delete main` and the deletion of this stage's unmerged branch were refused.

**Checks the user made on 2026-12-28** (recorded as seen, nothing more)

- Sentry: the event `Error: sentry:check test event`, tag `service=sentry-check`, appeared in the project, 2 events.
- Grafana Cloud, Explore, with a token the user created with write rights only (its scopes not read back):
  - traces of `tenancy` and `web` (Tempo);
  - `tenancy`'s `http_server_request_duration_seconds_count` and `notification`'s series (Prometheus);
  - `notification`'s logs (Loki).
- The token scopes are still taken from Grafana's documentation.

**Decisions**

- The guard reads the pull requests itself, from GitHub, at the time of the command. The alternative, a working agreement only, would leave "only merged" unchecked.
- `--state all` instead of `--state merged`: the same lookup also shows an open pull request, which must stop the deletion.

**Checks**

- `tooling/scripts/test/branch-deletion-guard.test.ts` (new):
  - the allowed form;
  - refused: no pull request, only closed ones, only a fork's, an open one, an unreadable lookup;
  - 26 refused command forms, each of which never asks the lookup, plus refspecs with a colon, `--prune`, continued lines, git's own push programs, two deletions on one line, and refused `cd`/outside-project commands that must not ask the lookup;
  - `evaluate`, gh's output parsed, and the lookup's exact git and gh calls (a fake runner): `--repo`, cwd, environment, and every failure giving "unknown".
- The tests fail when the merged condition is removed (4 failed) and when the continuation join is removed (2 failed); checked.
- `pnpm verify`.

**Reviews**

- Database: no findings.
- Security: one high, fixed: a command continued over two lines (`\` or a backtick, then a newline) could carry a refspec the guard did not see. Mediums fixed: the hook timeout, gh's repository and environment, `git-push` run directly. Lows accepted and recorded in ADR 0030: the user's own git aliases, a tag with a stage branch's name.
- Security, second round: one high from before this stage, fixed: only the first git of a command was checked, so `git rebase -x "git push origin +main"` passed. Now every git is checked and one run by another may not push; git settings that run a command (pager, editors, ssh) are refused. Lows fixed: the push URL is read (`--push`), another host is refused, a new empty directory per lookup, `--limit 100`, `git-subtree` and `git-remote-*` run directly. Low accepted: a reused branch name (below). The tests fail when only the first git is checked (6 failed; checked).
- Security, third round: one critical, introduced by the second round's fix and fixed before any push: a refspec ending in `git` (`HEAD:refs/heads/git`) ended the checked part of a push, so a later `HEAD:refs/heads/main` went through. A push is again checked against every word to the end. Two highs fixed: a git inside an option's value (`--exec=git push`), and variables that make git run a command (`GIT_SEQUENCE_EDITOR`, `GIT_EDITOR`, `EDITOR`, …) and `--config-env`. Low fixed: only GitHub's URL forms are read for `origin`. The tests fail when the push is cut at a later git word, and when `isGit` misses `--exec=git` (2 failed each; checked).
- Security, fourth round: two highs fixed, both gaps from before this stage: a wildcard as git's name (`/usr/bin/gi? push origin +main`), and a git inside combined short flags (`-qx"git push …"`). Medium fixed: a command-running variable named without `=` (`printf -v GIT_EDITOR …; export GIT_EDITOR`, `Set-Item env:…`). Low fixed: an `origin` with two push URLs is refused. The tests fail when the wildcard check and the loose git count are removed (7 failed; checked).
- Security, fifth round: two highs fixed, both from before this stage: a `$` expansion inside git's subcommand (`git pu$X'sh' origin +main`) or a gh api flag (`-$Y'X' PATCH`) hid what the guard checks; now any `$` in a git or gh command is refused. Mediums fixed: a variable name spelled with `$`, an extglob as the program. Low fixed: `[!x]` read as negation. The tests fail without the `$` rule (6 failed; checked).
- Security, sixth round: four highs from before this stage (Bash backticks, brace sequences, PowerShell expressions in parentheses, splatting) and a medium (text piped into an interpreter). Fixed by one structural rule instead of one pattern each: a line that pushes, merges or calls git or gh uses plain words only (ADR 0030). The tests fail without it (13 failed; checked). Accepted: a command built where no word of the line names git, gh or a push (`base64 -d | bash`), like a script file.
- Security, seventh round: one high from before this stage, fixed: an unquoted wildcard built the subcommand from a file name (`touch push && git pu?h origin +main`); `?` and `*` now count as building words. Medium fixed: a program name built at run time behind a wrapper (`command /usr/bin/gi? …`) is refused on every line. Low fixed: `parallel` and `rush` count as `xargs`. Low accepted: a local tag named like the stage branch. The tests fail without these rules (8 failed; checked).
- Security, eighth round: two highs from before this stage, fixed: a backslash escape (`git pu\sh`, `gh api -\X`) and a bracket glob (`git [p]ush`). The plain-words rule became an allowlist of characters (ADR 0030). Medium accepted in ADR 0030: a program name built behind an unknown launcher on a line that names neither git nor push. The tests fail with the old list of refused characters (4 failed; checked).
- Security, ninth round: one critical and one high from before this stage, fixed: a separator inside quotes (`git push -u origin "stage/x;x" HEAD:refs/heads/main`, `gh api "--jq=.|." --method PATCH`) split the line for the guard and not for the shell. A quoted separator or an unclosed quote is now refused on such a line. The tests fail without it (6 failed; checked).
- Security, tenth round: no critical or high left. Medium fixed: empty quotes, an argument the shell passes and the guard dropped, are refused. Still accepted (ADR 0030): a program name built behind an unknown launcher, a reused branch name, a tag named like a stage branch.
- Accepted: an SSH alias is trusted to point at GitHub; a script file the guard never sees (as before).
- Architecture: mediums fixed (`CLAUDE.md` said `--state merged`; the hook timeout); lows fixed (lookup last; `--repo` from `origin`).
- Tests: mediums fixed (the lookup was asked for refused commands; gh's arguments were untested); lows fixed.

**Deferred**

- What Claude Code does when a PreToolUse hook times out is unverified; the 30 s margin is meant to keep it from happening.
- A new branch reusing a merged stage branch's name, before it has a pull request, would count as merged (ADR 0030). Stage names carry a new number, so this is unlikely.

## Stage 24: closing the last-owner race (2026-12-28)

**What changed**

- Every path that removes or demotes an owner was checked (docs/adr/0031):
  - taking an owner assignment away, which also covers changing a role and stepping down: access already locks the tenant's owners, safe;
  - deleting or editing a tenant role: never touches the owner system role;
  - `member.removed`: drops a subject's roles without the last-owner rule, which was the race;
  - a failed provisioning's compensation: drops the would-be owner of a tenant that never became active, intended.
- Access: a member's removal is reserved before tenancy deletes the membership.
  - New operation `POST /v1/tenants/{id}/removals`, needing `access.assignments.manage`. It is refused (409) while the subject holds a role.
  - Migration `1766700000000_membership-removals.sql`: `membership_versions.removing`, and version 0 allowed for a row made before any membership event.
  - `addAssignment` locks the subject's row and refuses (409) during a reservation, so a role and a reservation never both succeed.
  - The removal event, or a newer `member.added`, ends the reservation. An older, late `member.added` does not.
- Tenancy's removal, in order:
  1. check the membership exists (404 otherwise);
  2. take the next membership version;
  3. reserve the removal in access at it;
  4. delete the membership, with the event at that same version; only a membership made before the reservation (migration `1766700000000_membership-version.sql`: each membership stores its `member.added` version), so one removed and added again meanwhile stays.

  The old `GET assignments?subject=…&limit=1` check is gone.

- ADR 0031; ADR 0024 amended: the race is closed, removing needs `access.assignments.manage`, a quick re-add no longer loses a role, and a removal no longer pages assignments. Both services' READMEs and the handbook's deferred list are updated.

**Decisions**

- Recommended: a reservation in access under one row lock. The invariant spans two services, but the only write that could break it, giving a role during a removal, happens in access. So access's own lock serializes it, with no cross-service lock.
- Rejected:
  - access refusing roles to non-members: it learns memberships from events, which lag;
  - a removal event that keeps the last owner: it leaves an owner who is no member;
  - a saga;
  - keeping the flag after the removal event (a tombstone): every member added back would be refused a role until its event.

**Reviews** (architecture, security, test, database: no critical or high)

- Fixed:
  - an older removal could delete a membership made again after it was reserved, while access ignored its stale event (database and security medium): memberships keep their version;
  - the tests now force both lock orders, count only row-lock waiters, assert which owner remains, and cover a repeated removal event and a reservation two removals leave behind (test mediums and lows);
  - ADR 0024's stale lines on the re-add and on paging (architecture medium); the access README.
- Accepted, recorded in ADR 0031:
  - the version comes from the caller: anyone with `access.assignments.manage` can reserve far ahead and freeze a role-less subject until a database fix (security and architecture medium). Only tenancy may reserve once services have their own identity;
  - after the removal event, access may again give the former member a role, for a BFF whose membership check came just before the removal (architecture medium);
  - two removals at once can leave a reservation until the member is added back; tenancy reports a stale reservation as "still holds roles";
  - a timeout after access reserved leaves the member without roles until removed again.

**Checks**

- `services/access/test-integration/postgres-access-store.test.ts` (real PostgreSQL):
  - a role given and a removal reserved at the same time: exactly one succeeds, with the subject's row present and before any membership event;
  - the ADR 0024 race: the role given during a removal is refused, of two owners stepping down at once only one succeeds, and an owner remains after the removal event;
  - in each order (forced): the role first, then the reservation is refused; the reservation first, then the role is refused;
  - the event ends the reservation, the same event again changes nothing, and a late older `member.added` does not;
  - two reservations, the older applied: the reservation stays until a newer `member.added`;
  - refusal while roles are held, a stale version, tenant isolation.
- The existing test of two owners removing each other at once covers the assignment path.
- The tests fail when `addAssignment` ignores the reservation (4 failed; checked).
- Unit tests in both services. Tenancy's member store test checks the removal event carries the reserved version, and that a member added again after a reservation is not deleted by it (fails without the version condition; checked).
- `pnpm verify`, `pnpm test:integration`, `pnpm web:e2e`.
  - In the full integration run, one messaging broker test failed with `ECONNRESET`; messaging is unchanged, and alone it passed.
  - The first `pnpm web:e2e` run timed out in `members.spec.ts` while signing in, before any member request; the run after passed 32 of 32.

**Deferred**

- While a removal is reserved (until its event is handled, normally under a second), the subject can be given no role. A member added back within that time gets its role refused, and the BFF takes the membership back; trying again works.
- If tenancy fails after reserving, the member stays without roles until it is removed again.

## Stage 25: the root README (2026-12-28)

**What changed**

- `README.md`: the status line says "through Stage 25" and adds what the earlier status line left out (the optional export to Grafana Cloud, delivery checks, guarded pushes, merges and stage-branch cleanup, a tenant always keeping an owner).
- `README.md`: the command table lists `pnpm sentry:check`, `pnpm check:workflows`, `pnpm ui:test` and `pnpm keycloak:theme` as the handbook does (docs/running-and-checking.md), and `project:init`'s `--port-base`.
- `README.md`: the layout names the `error-reporting` package, and the copy steps no longer say Stage 10 will extend `project:init` to OpenTelemetry and Grafana (the command never did).
- An empty changeset: no package changes.

**Decisions**

- The request for this stage was cut off after "the status line (it says". Done: the status line, the missing command row, and the other places the architecture review found where the README lagged the handbook. Nothing else was guessed.

**Checks**

- `pnpm verify` (formatting of the Markdown and the changeset). No check compares the README's commands with `package.json`; the new rows were checked by hand against docs/running-and-checking.md and `package.json`.
- Reviews (architecture, security, test, database): no critical or high. The architecture medium (the README still lagged the handbook) is fixed above. `apps/web/AGENTS.md`, written by `next dev`, stays untracked and out of the commit.

**Deferred**

- Whatever the rest of the cut-off request asked for.
- A test that every `package.json` script has a row in the handbook's command table (test review, low).

## Stage 26: docs follow-ups (2026-12-28)

**What changed**

- Stage 21's entry points to Stage 22 where it closed Stage 21's items: the CONNECT-grant check (in the checks and the deferred list; tested on a clean database only), the e2e tenant switcher test, and, under "Not verified", the token scopes (from Grafana's documentation; the tile's default still not verified) and the real export (the collector's counters, then the user's look in Explore, recorded in Stage 23).
- `docs/architecture.md`, the working-process row: after a squash-merge the stage branch is deleted and `git fetch --prune` runs; a leftover remote stage branch may be deleted one per command, only when its pull request from this repository was merged and none is open (ADR 0030).
- `README.md`: the status line through Stage 26.
- An empty changeset: no package changes.

**Decisions**

- Checked first, already current, left alone: the ADR index (0030, 0031), ADR 0014 and `CLAUDE.md` (the deletion rule), ADR 0024 and both services' READMEs (the race fix), the handbook's deferred table, the root README (Stage 25). Earlier stages' log entries that name the race keep their history; Stage 17's already says it was closed in Stage 24.

**Checks**

- `pnpm verify`. The pointers were checked by hand against the Stage 22 and 23 entries and ADRs 0028 and 0029.

**Reviews** (architecture, security, test, database: no critical or high)

- Medium, fixed: the CONNECT pointer said more than Stage 22 showed; it now says the check ran on a clean database only.
- Lows fixed: pointers for the e2e tenant switcher test and the Stage 21 review item; what the user saw in Explore, item by item; the deletion command in the working-process row; the README's status line through Stage 26.

**Deferred**

- Nothing new.

## Stage 27: a complete project rename (2026-12-28)

**What changed**

- `docs/plans/next-stages.md` (new): the plan of Stages 27 to 34.
- `project.config.json` has `displayName` ("SaaS Foundation"). `pnpm project:init` takes `--display-name`; without it a new name gives one ("acme-crm": "Acme Crm").
- The rename and `copy:drill`'s leftover scan cover the display name and the name in kebab, snake, SCREAMING, camel and Pascal case, each as a whole word, besides the scope (`tooling/scripts/src/project/names.ts`).
- The web app's title and the Grafana folder of the dashboard and the alert rules are the display name (the folder was "Platform").
- Every local service and the web app get `OTEL_RESOURCE_ATTRIBUTES=service.namespace=<name>` (`tooling/scripts/src/web/local-services.ts`). Prometheus's `job` label is now `<name>/<service>`; the e2e metrics test, the alert's description and the handbook's Grafana Cloud query follow.
- ADR 0032; ADRs 0003 and 0017 amended. README: the rename statement says what is renamed and where an old name may stay. Handbook: running-and-checking (the folder, the job, the command), using-the-foundation (the rename), the ADR index.

**Decisions**

- `service.namespace` for the product, not a product prefix in every service name: OpenTelemetry defines the attribute for it, and log and trace queries by service stay unchanged.
- The leftover scan reads every file of the copy, not a list of known places; the allowed places stay those of ADR 0003 (`docs/adr/`, `CHANGELOG.md`, `FOUNDATION_BASE`).
- Keycloak's client ids (`web`, `local-dev-cli`) are fixed; the database and role names and the service names are per service. They stay.
- Database migrations and `infra/postgres/` are never rewritten, and names that a later rename would rewrite in database or code words are refused (`RESERVED_NAMES`, service, package and app folders).
- The display name is matched exactly and replaced first; a one-word display name gets a warning.

**Reviews** (architecture, security, test, database)

- Database, high, fixed: a later rename from a name like `tenant-id` or `tenancy` would have rewritten applied migrations, role names and settings. Now migrations and `infra/postgres/` are excluded and such names refused.
- Tests, high, fixed: a display name holding a one-word name was renamed in pieces (the display-name rule now runs first); `project:init` without `--display-name` replaced the display name even when the name stayed (`targetConfig`, tested).
- Mediums fixed: the Grafana folder quoted in YAML; a one-word display name warned about; `.` `+` `&` in a display name tested; the Pascal spelling at the end of an identifier and the bare scope renamed.
- Lows fixed: no rename onto an existing file; a hint to pass `--display-name` when the made one is too long; the web app's namespace tested; ADR 0017's verification line; the README on Keycloak's client ids; ADR 0032 on shared stacks and deployments.
- Re-checks (tests, database): both highs closed, no critical or high left. Fixed after them: a one-word name's Pascal spelling no longer renames longer identifiers (`SessionStore`); a display name equal to the PascalCase name is refused (a one-word name needs `--display-name`); every file name is checked before anything is written; names whose spelling is a word of the schema (read from the migrations and `infra/postgres/`) or a service's role are refused, and a current name that fails gets a warning. Not taken: checking the scope (it carries its `@`).
- Not taken: asserting in e2e that no series is left under the bare `job="access"` (Prometheus keeps an earlier run's series for five minutes, so it would flake); skipping `.env` in the rename walk (it was walked before; `.env` holds no product name today).

**Checks**

- Unit tests (`names.test.ts`): the display name and each spelling are renamed and reported when left behind, longer words are not, a one-word name is renamed once per spelling, the history files are left alone. `local-services.test.ts`: the namespace.
- `pnpm verify`; `pnpm copy:drill` (the drill renames to "drill-product", display name "Drill Product", and finds no leftover); `pnpm web:e2e` 32/32, the Prometheus test reading `job="saas-foundation/access"`; `pnpm test:integration`; `pnpm infra:test`.
- After the review fixes: `pnpm verify`; `pnpm web:e2e` 32/32; `pnpm copy:drill` OK on the second run. The first run failed in two `@workspace/error-reporting` tests that spawn a process ("says it is off and sends nothing without SENTRY_DSN", "ends with an error on an unhandled rejection without SENTRY_DSN too"), each at Vitest's 5 s timeout during the drill's uncached full verify. Unchanged code; recorded for Stage 28.

## Stage 28: root causes of the flaky tests (2026-12-28)

**What changed**

- `pnpm test:integration` runs four packages at a time (`--concurrency=4`; it was Turbo's 10). CI's two integration jobs use the same script.
- `@workspace/error-reporting`'s two process-starting suites get a 30 s limit (Vitest's default was 5 s), and each child they start is ended after 20 s.
- The export test's retry of a failed POST (Stage 22) is removed.
- Access's two lock tests ("two owners removing each other", "two edits of the same version") fail with the blocked work's own error when it fails first, instead of "never waited" after 10 s.
- Messaging's second broker provisioning test gets 180 s, the limit its first run has in `beforeAll`.
- ADR 0033; the handbook's `test:integration` row; the ADR index.

**What was found** (docs/adr/0033)

- Keep-alive, checked first: no race between `startServer` and undici on the host. undici 8.12.4 (Node 26.13.1) reused an idle socket after gaps up to 2.9 s and opened a new one from 3.1 s, against the server's `Keep-Alive: timeout=5`. 10 000 back-to-back GET-then-POST pairs (50 in parallel) and 420 pairs after idle gaps of 2.9 to 5.1 s: no failure. The probes ran in the scratchpad, against `packages/http/src/server.ts` with Express and the global `fetch`; re-run them after a Node or undici upgrade if a socket error comes back. The container path of Stage 21's case (Docker on a Linux runner) was not probed.
- The integration and verify cases share load. The integration run took 3 min 01 s at four packages and 3 min 15 s at ten (one run each). The error-reporting children take 0.4 s on an idle machine.
- The e2e cases: cause unknown. In this stage the `members.spec` tests took 0.5 to 10.5 s.
- Stage 22's deferred "host-to-container connection flakes in `test:integration` under load" is addressed by the bound. A reset by Docker's port forwarding under other load stays environmental.

**Decisions**

- Bound the load and fit each limit to its work; no retries (docs/adr/0033). Recommended over test retries, larger limits everywhere, one shared set of containers and `--concurrency=1`.

**Reviews** (architecture, security, test, database)

- Test:
  - Highs fixed: the ADR cited checks not yet run, and wrong stage numbers.
  - Mediums fixed: e2e "hangs" was unsupported (now "cause unknown"); "no race" was too strong (now host only); the undici mechanism is now measured; "every other test" had its own limit was false; a hung child was left running.
  - Lows fixed: counts and wording.
- Architecture (no critical or high): mediums fixed (the stage-log entry, the probe's versions and parameters recorded here, overclaiming phrases); the runner's vCPUs fixed.
- Database (no critical or high): the ADR's PostgreSQL case is worded as unrecorded (fixed); the misleading "never waited" fixed (low).
- Security: no critical, high or medium.
- After the reviews: the messaging provisioning test's 180 s (one limit, under the ADR's rule), and the ADR's account of it.

**Checks**

- `pnpm verify`.
- `pnpm web:e2e`: three runs in a row, 32 of 32 each (1.1, 1.4 and 1.1 min).
- `pnpm test:integration`: the first four runs passed, 13 of 13 tasks each (4 min 06 s while the reviewers ran, then 4 min 03 s, 3 min 13 s and 3 min 11 s). The fifth failed: messaging's "provisions idempotently" at its 60 s limit (it took 25 to 41 s in the others). That test now has 180 s, like the same provisioning in `beforeAll` (docs/adr/0033). Then three runs in a row on the final code, 13 of 13 each: 4 min 02 s, 3 min 22 s and 3 min 15 s. The provisioning test took 58.6, 34.0 and 32.9 s in them; the first would have failed again at 60 s.
- CI: the pull request's run, without a re-run (Stage 29's entry says if one was needed).

**Deferred**

- `spawnSync` tests in `tooling/scripts` (`protect-files`, `service-template`, `provision-script`, `template-link`) have no hang bound: Vitest cannot end a blocking call. Not seen failing.
- If a PostgreSQL connect timeout comes back at four packages: an optional `connectionTimeoutMillis` in `createPool` for test pools, rather than a retry.
- Access's owner-row lock (`postgres-access-store.ts`, `removeAssignment`) has no `ORDER BY` before `FOR UPDATE`. Today's plan takes the rows in one order; another plan could deadlock two removals (40P01). Not seen.
- Access's two lock tests count every ungranted lock in the cluster. They could filter by lock type, as the reservation tests do.
- Capturing which browser step waited in an e2e timeout, without traces or screenshots (they would record the password).
- `apps/web/AGENTS.md`, generated by `next dev`, stays untracked. Whether to commit it, ignore it or turn off `experimental.agentUpgrade` is its own decision.
- Whether four at a time holds on CI's runner: shown by this stage's CI run only.

## Stage 29: services call each other with their own identity (2026-12-28)

**What changed**

- `@workspace/auth`:
  - `clientCredentialsTokens` gets a service's own token. It uses the client credentials grant with `client_secret_post`, follows no redirects, has a time limit and parses the answer with Zod. It caches the token until 30 s before expiry, and calls made at the same time share one request.
  - `callingService` and `requireCallingService` recognize a service's token by `azp` together with the service account's username.
- The realm gets the client `tenancy-service`: confidential, client credentials only (standard, implicit, password, device and CIBA grants and token exchange all off), the `api` audience, and its secret from `${TENANCY_CLIENT_SECRET}`.
  - `pnpm infra:up` creates or updates the service clients in an existing realm through `kcadm`, with the secret on stdin.
  - It refuses a service client that has a user flow on or a literal secret.
- Access: `POST /v1/tenants/{id}/removals` (docs/adr/0031) takes only tenancy's service token and gives every other caller 403. The use case no longer checks `access.assignments.manage`.
- Tenancy:
  - it reserves a removal with its own token and needs `SERVICE_CLIENT_SECRET`;
  - the member limit and decisions keep the user's token;
  - a refused or missing service token is reported as 503.
- Local plumbing:
  - `.env.example` has `TENANCY_CLIENT_SECRET` (generated);
  - compose passes it to Keycloak;
  - `web:dev` and `web:e2e` pass it to tenancy (`LocalService.requires`);
  - the test Keycloak gets a random one.
- ADR 0034. Amended: ADR 0031 (who may reserve), ADR 0024 (removing needs only `tenancy.members.manage`), ADR 0013 (a second kind of caller).
- Handbook: `architecture.md` (authentication), `running-and-checking.md` (the Keycloak clients and what `infra:up` applies), `using-the-foundation.md` (the "Add a service" step and the deferred row), the access and tenancy READMEs, and the ADR index.

**Decisions**

- Client credentials per calling service (docs/adr/0034). Recommended over token exchange, mutual TLS and shared static keys.
- The service-only check sits in the handler (presentation), next to authentication, and the use case takes no caller.
- **Behaviour change.** Removing a member who holds no role needs only `tenancy.members.manage`. The BFF's rollback of a member it could not give a role therefore works now.
- The client id is fixed (`<service>-service`), not configurable: access recognizes tenancy by it.

**Reviews** (architecture, security, test, database)

- Test:
  - High fixed: no test showed that a caller without `tenancy.members.manage` never reaches the reservation, which goes out with tenancy's token. The test now records every reservation.
  - Mediums fixed: the "no login form" check passed for the wrong reason, so it is replaced by a device-grant refusal against the real Keycloak; device and CIBA were not enforced by the realm check, and now they and token exchange are.
  - Low fixed: a test case that could no longer happen (a refused reservation reported as 403).
- Security (no critical, high or medium):
  - lows fixed: the same two checks, and the ADR's claims about them;
  - the 400-before-403 order is recorded in the ADR;
  - the other lows are deferred below.
- Architecture (no critical or high):
  - Mediums fixed:
    - the stale access and tenancy READMEs;
    - ADR 0024 and ADR 0013 now name ADR 0034;
    - `SERVICE_CLIENT_ID` is dropped, since any other value could not work.
  - Lows fixed:
    - the access operations' header;
    - the `infra:reset` sentence in the handbook;
    - the handbook's "Add a service" step;
    - the unverified protocol-mapper update, now noted in the code.
- Database (no critical or high): fixed:
  - ADR 0031's Decision and Consequences, which named the old permission;
  - the access use cases' header;
  - the risk that remains if a tenancy token leaks, now in ADR 0034.
- Stage 28's CI passed without a re-run.

**Checks**

- `pnpm verify`.
- `@workspace/auth`'s integration tests against a real Keycloak, 13 of 13. A route guarded with `requireCallingService` answers 204 to tenancy's real token and 403 to a user's.
- Before the review fixes: `pnpm test:integration` 13 of 13 tasks (3 min 35 s), `pnpm infra:test` 65 of 65, `pnpm web:e2e` 32 of 32 (removing a member end to end with tenancy's real token).
- On the final code: `pnpm test:integration` 13 of 13 tasks (3 min 07 s), `pnpm web:e2e` 32 of 32, `pnpm copy:drill` OK; `pnpm infra:up` applied the service client to the existing realm twice (create, then update).

**Deferred**

- Service identities for the notification dispatcher (docs/adr/0021) and for usage recording (docs/adr/0019).
- Per-service token audiences (docs/adr/0013): a tenancy token could be replayed to another service that took the `api` audience. It would gain nothing there beyond what tenancy may do.
- Dropping the cached service token and retrying once when access answers 401 (key rotation, a revoked client). Until it expires, removals then fail with 503.
- No negative cache and no backoff for token requests while Keycloak is down.
- Pinning the service account's `sub`, or also requiring Keycloak's `client_id` claim, besides `azp` and `preferred_username`.
- The service-only check before body parsing (a route middleware), so that a malformed body from a user also gets 403.
- Whether `kcadm update` changes an existing client's protocol mappers (unverified; noted in `keycloak-realm.ts`).
- `apps/web/AGENTS.md` stays untracked (Stage 28's entry).

## Stage 30: invite members by email (2026-12-28)

**What changed**

- Tenancy:
  - an `invitations` table under row-level security (`ENABLE` and `FORCE`, tenant policy). The app role may only insert and mark an invitation accepted or withdrawn; a trigger refuses any change once it is used.
  - `GET`, `POST /tenants/{id}/invitations` and `DELETE …/invitations/{id}` (members permissions), and `POST /invitations/accept` (no permission: the link and the invited, verified address).
  - The token is `<tenantId>.<32 random bytes, base64url>`; only the SHA-256 hash of the secret is stored. 7 days, single use.
  - Open invitations hold seats: members plus open, unexpired invitations stay within the plan's `members` limit, under the tenant row's lock. Accepting does not ask again.
  - The email is sent through the notification service with tenancy's own token, while tenancy waits; an email not sent withdraws the invitation (`not-sent`) and answers 503.
  - New settings `NOTIFICATION_URL` and `INVITATION_URL` (https except on localhost; no query, fragment or credentials).
  - Removed: `POST /tenants/{id}/members`, its use case and store method.
- Notification: `POST /tenants/{id}/invitation-emails`, for tenancy's service token only; it sends at once and stores nothing.
- Contracts and audit: `tenancy.invitation.created.v1`, `.accepted.v1`, `.revoked.v1`, without addresses, audited.
- Web app:
  - the members panel invites by email and lists the open invitations, each with a Withdraw button; the "Add a member" form is gone;
  - BFF routes `/api/tenants/{slug}/invitations`, `…/invitations/{id}` and `/api/invitations/accept`;
  - the page `/invitations/accept?token=…`, which sends a user to login and back with the token, accepts on a button press and sends no `Referer`;
  - messages in en and de; activity labels for the three events; the account page's hint no longer says to pass the ID on.
- `web:dev` and `web:e2e` give tenancy the two new settings.
- ADR 0035. Amended: ADR 0024 (no adding by ID), ADR 0021 (the service operation), ADR 0034 (the token also reaches notification), ADR 0019 (the limit is asked at invite).
- Handbook: `architecture.md`, `using-the-foundation.md` (deferred rows), `running-and-checking.md` (Mailpit), the tenancy, notification and audit READMEs, and the ADR index.

**Decisions**

- Synchronous delivery through a service operation, recommended over an event the notification service queues: the raw token would sit in the outbox, the broker, a queue and append-only audit records.
- The seat is taken at invite, not at accept; a second open invitation to an address is refused.
- The member joins without a role, as an add did; a member then gives one.
- **Behaviour change.** Members can no longer be added by user ID.
- Downgrade rule recorded: a plan downgrade cancels no pending invitation, as it removes no member.

**Reviews** (architecture, security, test, database)

- Architecture:
  - High fixed: ADR 0034 still said tenancy's token reaches only access. It is amended, and ADR 0035 records the wider replay risk.
  - Mediums fixed:
    - the tenant name is now cleaned of control and format characters and cut to 200 before the email, so such a tenant can invite;
    - a failed withdrawal no longer hides the email's failure;
    - the ADR now records what a crash or a lost answer leaves behind.
  - Lows fixed:
    - withdrawing an expired invitation is refused;
    - the notification operations header;
    - ADR 0019 and the entitlement comment;
    - the config message.
- Security (no critical or high):
  - Medium recorded, not fixed: sending is not rate-limited. It is deferred, and ADR 0035 marks it a prerequisite of Stage 34.
  - Lows fixed: the tenant name; the failed withdrawal; `INVITATION_URL` refuses credentials.
  - Lows recorded in ADR 0035: invitations outlive their inviter's role; the `email_verified` assumptions.
- Database (no critical or high):
  - Mediums fixed:
    - column-level grants for the app role, and a trigger, so a used invitation can be neither reopened nor rewritten nor deleted, with an integration test;
    - the accept update is guarded too, and a test runs two accepts at once.
  - Lows fixed: the expired withdrawal; a comment on why the open-invitation index is not unique.
- Test (no critical or high):
  - Mediums fixed: concurrent accepts; the app role's privileges; contract tests that the events refuse an address; invitation routes through another tenant's path.
  - Lows fixed: a known SHA-256 vector; the accept page's messages, `no-referrer` and malformed bodies; clean-up in the e2e routes test.
- Stage 29's CI passed without a re-run.

**Checks**

- `pnpm verify`.
- Before the review fixes: `pnpm test:integration` passed; `pnpm web:e2e` 32 of 32.
- On the final code: `pnpm test:integration` 13 of 13 tasks (3 min 09 s; tenancy 56 tests), `pnpm web:e2e` 32 of 32 (an invitation through Mailpit, accepted by bob), `pnpm copy:drill` OK. No realm, infrastructure or dependency change, so no `infra:up` or `images:scan`.

**Deferred**

- Rate limits on invitation emails, per tenant and per address (a prerequisite of Stage 34).
- Choosing a role at invite time; resending an invitation; retention of old invitations.
- Withdrawing a member's open invitations when they are removed or lose `tenancy.members.manage`.
- `NOTIFICATION_URL` over https outside localhost, and an allowed origin for `acceptUrl` in the notification service.
- `FOR NO KEY UPDATE` instead of `FOR UPDATE` on the tenant row (the members' lock uses the latter too).
- Polling `pg_stat_activity` instead of the fixed wait in the lock tests; a captured-log check of the notification's 503 path; resetting the tenancy HTTP test's shared stores per test; an accept into an inactive tenant in the integration tests; the `not-sent` payload against PostgreSQL.
- One shared schema for the tenancy→notification body and the locale lists (three copies today).
- `apps/web/AGENTS.md` stays untracked (Stage 28's entry).

## Stage 31: audit role changes (2026-12-28)

**What changed**

- Contracts: `access.role.changed.v2` in a new `access-v2.ts` with its own catalog, `ACCESS_EVENTS_V2`. The payload is a union on `change`:
  - `created` has `after`;
  - `updated` has `before` and `after`;
  - `deleted` has `before`.

  `before` and `after` are the role's `{ name, permissions }`, the permissions sorted. It carries no member and no actor. Version 1 is unchanged.

- Access:
  - publishes version 2 next to version 1 for an edit and a deletion, in the change's transaction;
  - publishes version 2 alone for a new role;
  - deleting a role is now compare-and-set, like editing: 409 when the role changed meanwhile (`openapi.json` lists it);
  - the store's `addRole` takes its event, `removeRole` and `updateRole` take a list; a deletion answers `removed`, `missing` or `stale`;
  - the role APIs' descriptions say the audit trail keeps role names for good.
- Authz: unchanged. It binds only `ACCESS_EVENTS`, so version 1 keeps driving the decision caches.
- Audit:
  - records version 2;
  - checks version 1 and acknowledges it without recording it, so each change is recorded once. The handler stays, because a broker binding stays once declared.
- Web app:
  - the activity panel names a role change by the role (`old → new` when it was renamed), and a version 1 record by the role's id. The label is now "Role created, changed or deleted".
  - The roles panel reloads the roles after a refused deletion too, and says when the role changed meanwhile or may not be deleted.
- ADR 0036. Amended: ADR 0013, 0017, 0020 (including the body), 0023.
- Handbook: `architecture.md`, `using-the-foundation.md` (the worked example of a `.v2`; a new catalog joins the audit test's list), the access, audit, authz and contracts READMEs, the ADR index.

**Decisions**

- A new version, recommended over new fields in version 1: version 1 is a strict object, so its consumers would refuse new fields.
- Version 2 has a catalog of its own, so the decision caches never bind it.
- Audit acknowledges version 1 rather than recording both versions, so each change is recorded once.
- Creating a role is now audited.
- A deletion compares the role, so the recorded "before" is what was deleted.
- One-step switch here, because the foundation runs nowhere yet. ADR 0036 records the exact loss window of a one-step switch against running services, and the three-step expand-then-contract a product copies instead.
- **Behaviour change.** Deleting a role that changed after it was read answers 409.

**Reviews** (architecture, security, test, database): no critical or high findings.

- Architecture:
  - Mediums fixed:
    - the deploy window, written into ADR 0036 with the three-step rollout;
    - ADR 0020's body;
    - the roles panel after a 409 (it reloads and explains).
  - Lows fixed:
    - docs in step (contracts README, using-the-foundation, ADR 0017, access README);
    - the permissions are sorted when the event is built, as the contract says;
    - the permission-key rule is a named domain constant with an equality test;
    - contracts export only what is used;
    - `RemoveRoleResult` instead of 'updated' for a deletion;
    - a `switch` instead of nested ternaries.
- Security:
  - Medium: the same deploy window, recorded in ADR 0036 as above.
  - Lows fixed:
    - role names are kept for good, said in ADR 0036, the access README and the API descriptions;
    - a test that the largest role change fits the 64 KiB payload limit.
- Test:
  - Mediums fixed:
    - the panel's ordering assertion could no longer fail; it is fixed, and a version 2 record is rendered;
    - HTTP tests of a deletion (204, 404, 409);
    - an integration test of a deletion and an edit at the same time.
  - Lows fixed:
    - a stale deletion after a rename;
    - a role gone before its deletion;
    - deleting a role with a permission the catalog dropped;
    - the contract's limits refused and accepted;
    - the version 2 catalog in the label test;
    - the role's id absent in the e2e test;
    - a test that `ACCESS_EVENTS` holds version 1 only.
- Database:
  - Medium fixed: the payload size test.
  - Lows fixed: the concurrent test; the stale and cross-tenant deletions write both versions' events; the sorted permissions. The deploy gap is recorded.

**Checks**

- `pnpm verify`.
- `pnpm test:integration`. In the first full run, 12 of 13 tasks passed (3 min 33 s; access 52 tests). Audit's image test still published version 1 role events and waited for their records. It now publishes version 2, and audit's integration tests then passed 30 of 30.
- `pnpm web:e2e`: 32 of 32, including the activity test with two version 2 records and none of version 1.
- `pnpm copy:drill`: OK.
- No realm, infrastructure, Dockerfile or dependency change, so no `infra:up` and no `images:scan`.
- CI, first run: one e2e failure in `tenants.spec.ts`. After a deletion it looked for the role's name on the whole page, and the activity panel now names it, once the audit record had arrived (later locally than on CI). Same-tenant deletions are now checked in the roles card. The cross-tenant checks stay page-wide, the activity included.

**Deferred**

- An actor (who changed the role) in the role events; events carry no actor yet (ADR 0020).
- A hint in the role editor that role names are kept in the audit trail for good. The API descriptions and the READMEs say it today.
- A sorted-and-unique check in the version 2 schemas; the publisher sorts today.
- A shared expand-then-contract switch (record both versions until a cut-over) for products that run; ADR 0036 describes the three deploy steps instead.
- `apps/web/AGENTS.md` stays untracked (Stage 28's entry).

## Stage 32: billing (2026-12-28)

**What changed**

- A billing service (`services/billing`, from `service:new`, port offset 406), a platform service with one database:
  - a `PaymentProvider` port with three choices by `BILLING_PROVIDER`: `none` (the default; reads work, the rest answers 503), `fake` (in memory, with its own hosted pages; only with `NODE_ENV` `development` or `test`) and `stripe` (stripe 23.4.0, API `2026-12-16.endive`, off unless configured);
  - its own model: customers in `provider_refs`, the subscription with a `version`, invoices;
  - API: read billing and invoices, start a hosted checkout, open the hosted portal, cancel at period end and resume (`billing.subscription.read` and `billing.subscription.manage`, held by owners);
  - webhooks at `POST /webhooks/<provider>`: the raw body is verified by the adapter, recorded once in the inbox, and the provider's current subscription is read and stored under the tenant's lock; `billing.subscription.changed.v1` goes out through the outbox;
  - a contract suite for both adapters (the webhook part offline; Stripe's API part only against its test mode).
- Packages: `recordInInbox` in messaging (for an inbox without a broker message), `rawBodyRoutes` and `rawBody` in http, `billing-v1.ts` and the two permissions in contracts.
- Entitlement:
  - the `solo` (1 member) and `team` (10 members) example plans;
  - the `billing-subscriptions` consumer, which applies the subscription forwards only (`subscription_versions`); ended or no plan → the default plan.
- Audit records `billing.subscription.changed.v1`.
- Web app:
  - a subscription card on the tenant page: buy a plan, cancel at period end or keep renewing, manage payment; the browser goes to the provider's page (https only, or http on this machine), and the backend sets the return path from the tenant's slug;
  - two BFF routes (`billing/hosted-pages` POST, `billing/subscription` PUT);
  - the activity label for subscription changes.
- `check:deps`: `payment-sdk-only-in-its-adapter`, which allows `stripe` and `@stripe/*` only in billing's Stripe adapter and its tests.
- Infrastructure: billing's database roles, broker user and local service (`.env.example` gets `BILLING_MIGRATOR_PASSWORD`, `BILLING_APP_PASSWORD`, `RABBITMQ_BILLING_PASSWORD`).
- e2e: alice on the single-member `solo` plan buys `team` on the fake's page, and the members limit goes from 1 to 10; cancel, resume, and ending in the portal back to Free. The BFF's refusals are tested too.
- ADR 0037. Amended: ADR 0019.
- Handbook: "Switching the payment provider" in `using-the-foundation.md`; `architecture.md`, `getting-started.md`, `running-and-checking.md`, `glossary.md`, the ADR index, the root README and the billing and entitlement READMEs.

**Decisions** (ADR 0037)

- A port with a fake and a Stripe adapter, recommended over Stripe only: the fake runs every test and the local stack without keys.
- Each webhook reads the provider's state instead of applying its payload, so late or repeated deliveries cannot undo a newer change.
- Hosted checkout and portal only: no card data, no SDK in the web app.
- Downgrade: nobody is removed (ADR 0024); `limit.reached` is published and invitations are refused until the tenant is under the limit.
- Operator and subscription both write the plan; the later one wins.
- Stripe's `unpaid` ends the plan; `past_due` keeps it while Stripe retries.

**Reviews** (all four ran to completion; no critical or high finding)

- Database:
  - Mediums fixed: an invoice could move back from paid (now only forwards); the provider call inside the lock is bounded (`lock_timeout` 5 s, Stripe timeout 5 s with one retry) and recorded in the ADR.
  - Lows fixed: subscriptions are replaced only by a higher version; a second customer of one tenant keeps the first, and a customer id another tenant holds is refused (`23505`); the resolver policy needs no tenant set; the index comment.
  - Recorded: versions restart if billing's row is lost; two checkouts paid at once.
- Security:
  - Lows fixed: the fake needs `NODE_ENV` `development` or `test`; hosted sessions expire after 30 minutes, the portal link works once, and the fake's pages send `referrer-policy: no-referrer`.
  - Recorded: the return path is checked for its form, not its tenant.
- Architecture:
  - Mediums fixed: the lock cost, `unpaid` → ended, the root README.
  - Lows fixed: ADR 0019 amended; checkout passes the request's correlation id; no subscription refs; `amount_due` for invoices; the queue list in the handbook; billing in the broker test; the `solo` comment.
- Test:
  - Mediums fixed: the HTTP tests start a fresh service per test; the dependency rule also covers `@stripe/*`, with a fixture; webhooks over HTTP (applied once, a repeat changes nothing, 500 when the store fails, no customer id in the log); the invoice contract; the Stripe test-mode run deletes its customers.
  - Lows fixed: every operation for a reader, a stranger and another tenant; the cross-tenant customer; entitlement's same version twice and an active subscription without a plan.

**Checks**

- `pnpm verify`.
- `pnpm test:integration`: 14 of 14 tasks (4 min 12 s; billing 18 passed, the 4 Stripe test-mode tests skipped without keys). The first run failed once: the inbox test read the inbox as the migrator, which `FORCE` row-level security hides; it now reads in the tenant's transaction.
- `pnpm web:e2e`: 34 of 34, the billing flow included.
- `pnpm images:scan`: six images, billing included; no CRITICAL, 3 HIGH reported for each.
- `pnpm copy:drill`: the first run failed in `packages/testing`, whose broker-user test still listed five services (see Deferred); OK after the fix.
- `pnpm check:template`: OK (in `verify`).
- `pnpm infra:test`: 67 of 67.
- Not run: Stripe's test mode (no keys; STOP-FOR-USER).
- CI, first run: `infra:test` failed. Its list of provisioned services lacked billing, and billing's roles were found but not expected. It had not been run locally before the push. Billing is now in the list.

**Deferred**

- **For the user (STOP-FOR-USER):** checking the Stripe adapter against Stripe's test mode needs test keys (`STRIPE_TEST_SECRET_KEY`, `STRIPE_TEST_PRICES`) in the environment of `pnpm test:integration`. Until then the adapter's API calls, the test card and the list order are unverified (ADR 0037).
- Two checkout pages paid at once can make two subscriptions at the provider; it needs the provider's own limit (ADR 0037).
- A restore tool that keeps billing's and entitlement's versions in step (ADR 0037).
- Revoking `DELETE` on `provider_refs` from the app role.
- An actor (who bought or cancelled) in billing's events; events carry no actor yet (ADR 0020).
- Prorated plan changes, tax, invoice PDFs, moving subscriptions between providers.
- Offline tests of the Stripe adapter's API calls with a stubbed HTTP client.
- An HTTP test of the 503 answers without a provider (the use case is tested).
- An e2e test of the BFF's 413 (the unit test covers it).
- Turbo's cache key of a package's tests does not include the repository files they read (`infra/compose.yaml` for `packages/testing`), so `pnpm verify` replayed a passing result after billing joined the broker; `copy:drill`, which starts without a cache, caught it. Declaring those inputs is deferred.
- `apps/web/AGENTS.md` stays untracked (Stage 28's entry).

## Stage 33: operator actions in `pnpm cli` (2026-12-28)

**What changed**

- `pnpm cli` gains the operator actions that needed SQL or a script until now:
  - `tenants list [--limit] [--after]`, `tenant show`, `members list`, `plan show` and `plan change --tenant <slug|id> --plan <plan>`;
  - `tenant create` still runs the provisioning saga;
  - the code is in `tooling/scripts/src/operator/` (arguments, calls, run, settings, entry);
  - it prints one JSON line; exit codes 0, 1 and 2;
  - it reads `OPERATOR_CLIENT_SECRET` from `.env` itself and never prints it;
  - it always looks the tenant up in tenancy first, by slug or id.
- Keycloak: a client `operator-service` (client credentials only, the `api` audience, secret `${OPERATOR_CLIENT_SECRET}`), applied by `infra:up`; `.env.example`, `infra/compose.yaml` and `@workspace/testing` get the secret.
- Tenancy:
  - operator-only `GET /operator/tenants`, `GET /operator/tenants/{slug|id}` and `GET /operator/tenants/{id}/members`;
  - the policy `tenants_operator_lookup` (a `SELECT` on `tenants` only, while `app.operator = 'on'`);
  - each tenant shown is recorded as `tenancy.operator.acted.v1` in the transaction that read it.
- Entitlement: operator-only `GET /operator/tenants/{id}/entitlements` and `PUT /operator/tenants/{id}/plan`. Each records `entitlement.operator.acted.v1` in the read's or the change's transaction, also for an unchanged plan.
- Packages:
  - contracts: `OPERATOR_SERVICE`, the two events and their payloads `{action, operator}`;
  - auth: `callingServiceGuard`, which guards a whole group of operations;
  - db: `setTransactionTenant`.
- Audit records both events with the operator's client as subject; the activity panel labels them "Operator action" (en, de).
- `service:new` refuses the name `operator`.
- e2e:
  - plans change through `pnpm cli plan change` (`e2e-operator.ts` and its helpers are gone);
  - `operator.spec.ts`: a plan change shows up as operator actions in the tenant's activity.
- ADR 0038. Amended: ADR 0019, 0020, 0021 and 0034.
- Handbook:
  - "Add an operator action" in `using-the-foundation.md`;
  - the `pnpm cli` rows in `running-and-checking.md` and the root README;
  - `architecture.md`, `getting-started.md`, `glossary.md` (Operator) and the ADR index;
  - the tenancy, entitlement and audit READMEs.

**Decisions** (ADR 0038)

- The operator is a service client of its own, recommended over SQL with per-operator roles or a cross-tenant user permission: every action is attributable to `operator-service` and audited.
- The operator endpoints sit in the services that own the data, recommended over an admin service, since there is no second use for one.
- "No record, no data": the record is written in the transaction of the read or the change, and a failed record fails the call.
- Tenancy is the only existence check: the CLI looks every tenant up there first.
- Entitlement's direct-database CLI stays as break-glass; it is not attributable.

**Reviews** (all four ran to completion; no critical or high finding open)

- Test:
  - Critical, fixed: `operator.spec.ts` waited for a look-up the CLI skipped when given an id. The CLI now always looks the tenant up.
  - High, fixed: no test that a failed record fails entitlement's call. Now the in-memory store can fail, and an integration test uses an outbox trigger.
  - Mediums fixed:
    - tenancy's failed record, tested against PostgreSQL and on all three routes;
    - the policy changes no tenant (update, delete, insert);
    - the operator's real token is refused on another service's route;
    - `pnpm cli` exits 2 with the usage.
  - Lows fixed: payload assertions, the other-service and 401 cases change nothing, a 400 for a non-UUID, paging records only its page, the default page, the 400s for `limit` and `after`, and the in-memory sort.
- Database:
  - Mediums fixed: the CLI always resolves the tenant through tenancy; tenancy reads and records in one transaction (`setTransactionTenant`).
  - Lows fixed: the paging query is `slug > coalesce($1, '')`, the write-refusal test, inbox and sagas in the zero-count check, and the count query without string building.
  - Recorded in ADR 0038: a slug that matches nothing is not recorded.
- Security:
  - Low fixed: the any-UUID finding, as above.
  - Recorded in ADR 0038: rotate the shared secret when operators change; the policy applies to every role under row-level security; `fullScopeAllowed`.
  - Answered: the audit service keeps all records in one control-plane database (ADR 0020), so a silo or failed tenant's records are stored like any other.
- Architecture:
  - Mediums fixed:
    - the any-UUID finding;
    - `operator` is a reserved service name;
    - the operator groups are guarded as a whole (`callingServiceGuard`).
  - Lows fixed: 401 and bearer security in the OpenAPI documents; tenancy's enums come from the domain; tenancy's action list is tested against the contract; ADR 0019 and 0021 passages marked as amended.
  - Recorded: the CLI repeats `operator-service` (see Deferred).

**Checks**

- `pnpm verify`. The first run failed in notification's test, which expected every entitlement event to be handled; operator actions notify nobody, so the test now lists the two it handles.
- `pnpm test:integration`: 14 of 14 tasks (4 min 6 s). Earlier runs failed:
  - Keycloak's realm import, on the too-long description (below);
  - once, a messaging test that timed out connecting to its container while the local stack ran (messaging is unchanged; it passed after);
  - my new write-refusal test, which read the tenants back as the migrator, whom `FORCE` row-level security hides them from;
  - once, a provisioning test (silo migration failure: the tenant stayed `provisioning`). Its code is unchanged, and it passed on the next two runs. Recorded under Deferred.
- `pnpm infra:up`: the first run failed to create `operator-service`. Its description was longer than the 255 characters Keycloak stores, and Keycloak said only `unknown_error`. Shortened, and the realm test now checks the length.
- `pnpm web:e2e`: 35 of 35, `operator.spec.ts` included.
- `pnpm infra:test`: 67 of 67.
- `pnpm copy:drill`: OK.
- `pnpm check:template`: OK (in `verify`).
- `pnpm images:scan`: not needed (no Dockerfile or service dependency changed).

**Deferred**

- Retiring entitlement's break-glass CLI (`node src/cli.ts plan assign`).
- One client per operator, or a token exchange from the person's sign-in, so the audit trail names people (ADR 0038).
- A local tenant read model in entitlement, so its operator endpoints answer 404 for an unknown tenant themselves.
- Operator actions not in this stage: reading the audit trail, replaying dead letters, failed notification deliveries.
- `TO <app role>` on the `app.*` policies; `fullScopeAllowed: false` on the service clients.
- The CLI's `operator-service` is a copy of the contract's name (tooling does not depend on `@workspace/contracts`).
- `operator.spec.ts` looks for its record among the panel's latest ones by time; many records written at once for South could push it off.
- `provisioning.test.ts` "exits with 1 after a failing silo migration" failed once with the tenant still `provisioning`; the cause is not known yet.
- The audit README never listed `billing.subscription.changed.v1` (Stage 32).
- `apps/web/AGENTS.md` stays untracked (Stage 28's entry).

## Stage 34: self-service onboarding (2026-12-28)

**What changed**

- A signed-in user with a verified address who belongs to no tenant makes one on the home page:
  - the empty state shows a form (name and slug), and the app's language goes along;
  - `POST /api/tenants` forwards it with the user's token (45 s; the browser waits 60 s);
  - on success the browser opens `/t/{slug}`.
- Tenancy:
  - `POST /tenants` `{slug, name, locale}`. It needs no permission, only a verified address (403 without one), and a user who is a member of no tenant (409 otherwise);
  - it runs the provisioning saga with the user as owner, a pool placement and the origin `self-service`;
  - a per-user session lock (`tenancy.self-service:<subject>`) means a parallel request gets 409;
  - an unfinished saga of the user is finished with its own slug only, before or after its owner step;
  - each request opens its own owner-confirmation listener and closes it after;
  - at most two requests run at once (503 for a third), with the locks on a pool of their own;
  - after the tenant is active, it asks notification for the welcome email (best effort, 10 s);
  - the migration `1767300000000_create-self-service.sql`: the saga's `origin`, an index on the owner, and the policy `provisioning_sagas_of_owner`;
  - the setting `OWNER_CONFIRMATION_TIMEOUT_MS` (default 15 s, at most 20 s);
  - a tenant makes at most `INVITATIONS_PER_DAY` invitations in 24 hours, withdrawn ones included (409 after that). This is a new setting, 20 by default; `web:dev` and `web:e2e` set 10 000, as the local database keeps the e2e tenants' invitations from run to run.
- Contracts: `TENANT_ORIGINS`; `tenancy.tenant.provisioned.v1` gets an optional `origin`.
- Entitlement:
  - a new consumer, `tenancy-tenant-plans`, starts a `self-service` tenant on `SELF_SERVICE_PLAN` (`solo`) when it has no plan yet;
  - no `entitlement.plan.changed.v1` for a first plan.
- Notification: `POST /tenants/{id}/welcome-emails` `{to, locale, tenantName}`, for tenancy's own token only; plain text in English and German, no link.
- e2e:
  - `pnpm web:e2e` makes a new fictional Keycloak user for each run (``pnpm web:e2e` was not run here, because the user's test copy was running; CI runs it in full._SIGNUP_USER`, through `kcadm`, with the password on stdin);
  - `self-service.spec.ts`: the user makes a tenant, owns it, starts on Solo ("1 of 1"), gets the welcome email in Mailpit, and is refused a second one;
  - the BFF route refuses another site, a form, an invalid body, no session and a member (409).
- ADR 0039. Amended: ADR 0015, 0019, 0021 and 0035.
- Handbook: `architecture.md`, `getting-started.md`, `glossary.md`, `running-and-checking.md`, `using-the-foundation.md`, the ADR index, and the tenancy, entitlement and notification READMEs.

**Decisions** (ADR 0039)

- A thin web flow and one tenancy endpoint over the existing saga, recommended over a sign-up service or the web app calling the steps.
- The abuse control is the rule itself: one tenant for a user who has none, under a lock of that user.
- The saga stores its origin and the provisioned event carries it; the entitlement service picks the plan from it. Tenancy names no plan.
- The owner is confirmed per request, recommended over a long-lived listener for now.
- Sign-ups are bounded (two at once, the locks on their own pool), so they cannot take the service's connections.
- Invitation emails get a daily budget per tenant (20, withdrawn ones counted), recommended over "no plan means a limit of 1". It closes the window before the plan is set.
- Keycloak's self-registration stays off.

**Reviews** (all four ran to completion; no critical or high finding open)

- Database:
  - High, fixed: two session locks per request on the service's main pool could starve it. Now the locks use a pool of their own, and at most two requests run at once.
  - Medium, fixed: an unfinished saga after its owner step was blocked by the membership check. Now the unfinished saga is checked first.
  - Lows fixed: tests for `DELETE` and `INSERT` under `app.subject`, the compensating state, a later run keeping the origin on PostgreSQL.
  - Lows deferred: see below.
- Architecture:
  - Mediums fixed: the same two as the database review.
  - Low fixed: the consumer name clash (now `tenancy-tenant-plans`).
  - Lows deferred: see below.
- Security:
  - Medium, fixed: the pool starvation (above).
  - Medium, fixed: before the plan is set, withdrawing and inviting again could send invitation emails without end, with a tenant name the user chose. Now the daily invitation budget applies, and ADR 0039's "at most two invitations" is corrected.
  - Lows fixed: the config comment (45 s); a service token as caller is tested (403).
  - Lows deferred: see below.
- Test:
  - Highs fixed: the BFF route's refusals (e2e); another user's failed or running tenant is never handed over.
  - Mediums fixed: 409 for a taken slug and for a member over HTTP; the origin kept by a later run, two requests at once making one tenant, and a membership of a tenant that is not active, all on PostgreSQL; the user's token on the BFF call.
  - Lows fixed: the 503 at the concurrency cap; the owner-confirmation timeout's default and bound; the misplaced doc comment in `tenant-data.ts`.
  - Mediums and lows deferred: see below.

**Checks**

- `pnpm verify`: OK.
- `pnpm test:integration`: 14 of 14 tasks (4 min 11 s). Tenancy's invitation store was run again after the setting was added: 15 of 15. An earlier run failed in tenancy's new integration test (`maxConcurrent` was not yet declared). It passed after the fix.
- `pnpm web:e2e`: 37 of 37 on the third run. The first run failed in 4 tests:
  - three member specs hit the new invitation budget, since the local database had kept North's invitations from the day's earlier runs. Fixed with the `INVITATIONS_PER_DAY` setting for local runs;
  - the self-service spec waited for Keycloak on the home page, which lets anyone in. It now opens `/auth/login`.
  - The second run failed only in the self-service spec: its "Name" label also matched "Address name". It is exact now.
- `pnpm infra:test`: 67 of 67.
- `pnpm copy:drill`: OK.
- `pnpm check:template`: OK (in `verify`).
- `pnpm images:scan`: not needed (no Dockerfile or service dependency changed).

**Deferred**

- Keycloak's self-registration, with `verifyEmail` and an SMTP server for Keycloak (unverified here).
- A per-address limit on invitation emails (one address invited by many tenants).
- Failed sagas keep their slugs, so one user can hold several slugs by failing again and again. Count or cap a user's failed sagas.
- Reserved slugs (`admin`, `api` and the like).
- A clearer 409 message for "an unfinished tenant with another slug".
- An error while releasing the lock turns a made tenant into a 500.
- A race between accepting an invitation and making a tenant: a user can end up in two tenants.
- `idle_session_timeout` for the lock pool.
- `unfinishedSlug` reads under `app.provisioning`, which is broader than needed.
- The welcome path reuses `MembersUnavailableError` and the invitation's locale and name helpers.
- Tests:
  - the per-request broker listener against a real RabbitMQ, opened and closed many times;
  - the welcome mailer's timeout, and what a 503 logs;
  - the form sending the app's language;
  - the audit and placements consumers with an `origin` in the payload;
  - a subscription that came before the provisioned event keeps its plan;
  - `createSignupUser` itself;
  - the welcome email's 400 cases for a blank or overlong name;
  - `tenants.test.ts` in entitlement records its writer calls more strictly;
  - same slug with another name gives 409.
- `apps/web/AGENTS.md` stays untracked (Stage 28's entry).

## Stage 35: future work (2026-12-29)

**What changed**

- `docs/future-work.md`: a short "do later, when the product needs it" list. For each item it says what happens today, when the work becomes necessary, the recommended fix with a rough size, and the related ADR and log entry. Four items, from the deferred lists of Stages 33 and 34:
  - A. public self-registration in Keycloak, together with C and a per-email invitation limit;
  - B. reserved slugs;
  - C. failed sign-up attempts keep slugs;
  - D. operators named individually in the audit trail.
- The page is linked from the root `README.md` and the handbook index (`docs/README.md`).
- An empty changeset: no package changes.

**Decisions**

- These four items are tracked in `docs/future-work.md` from now on. The deferred lists of Stages 33 and 34 keep their history.
- No code changed.

**Checks**

- `pnpm verify`: OK. Links and anchors checked by the architecture reviewer.

**Reviews** (architecture, security: no critical or high)

- Mediums fixed:
  - D's token exchange brings back the leaked-session risk ADR 0038 rejected. Its prerequisites are listed now.
  - B's reason was wrong: the slug never appears in an email. It now names the URL and the subdomain clash, and says the free-text name is not covered.
  - A was missing the concurrency bound ADR 0039 asks for.
  - C could leave a user stuck. It now says "same slug and name" and names a way out.
- Lows fixed:
  - A adds bot protection, rate limits, password reset and the email-change check.
  - B adds `xn--`, exit 2 in the CLI, existing slugs kept, and amending ADR 0015.
  - C adds narrowing `unfinishedSlug` and amending ADR 0039.
  - D names the exact-match checks and rotating the shared secret.

**Deferred**

- The root README's status line still says "through Stage 32".
- `docs/using-the-foundation.md`'s deferred table could link the new page.

## Stage 36: the language switch (2026-12-29)

**What changed**

- Reproduced in Chromium through Playwright against `pnpm web:dev`, with real cookies. Two causes (ADR 0040):
  - on `http://127.0.0.1:15000` the language route refused the switch (403, an empty page). It checks the Origin against the configured `localhost` base URL, and the cookie would have gone to the other host;
  - picking a language did nothing until the separate "Change language" button was clicked.
- Checked and sound: the cookie flags, next-intl's request config (cookie before `Accept-Language`) and caching.
- `next.config.ts` redirects `127.0.0.1` to the `localhost` base URL, with the path and query (`apps/web/src/server/loopback-alias.ts`). It does so only when the base URL is `localhost`.
- The switcher applies a language when it is picked.
  - From the keyboard, the arrow keys move the choice and Enter applies it.
  - The button stays, for the keyboard and for browsers without JavaScript.
- Why the tests missed it:
  - they ran only on the configured origin;
  - they always clicked the button after picking;
  - they never switched in the signed-in app area.
- New `apps/web/e2e/language.spec.ts`:
  - picking alone on a public page, through a reload and Keycloak's login page, then in the app area and through a reload;
  - the keyboard;
  - `127.0.0.1`.
- Changed tests:
  - `layout.spec.ts`'s switcher test runs without JavaScript now (the button's path);
  - `login-theme.spec.ts` no longer clicks the button.
- Handbook:
  - `getting-started.md`: 127.0.0.1 redirects;
  - `using-the-foundation.md`: picking applies it;
  - the ADR index row in `docs/README.md`;
  - ADR 0025 amended.
- The select carries `data-ready` once React has attached its handlers; the e2e tests wait for it.

**Decisions**

- A redirect of `next.config.ts`, not of the proxy. The proxy was tried first, and its redirect looped: there Next.js treats `127.0.0.1` and `localhost` as one host and makes the redirect relative.
- Apply on pick, but not on arrow keys: in Chromium on Windows each arrow press on a closed select is a change.

**Checks**

- The reproduction scripts (ad hoc, not kept; `language.spec.ts` covers the same cases):
  - before the fix, `lang` stayed `en` after picking, and `127.0.0.1` answered 403;
  - after it, both switch, and Keycloak follows.
- `pnpm verify`: OK. `apps/web/test/loopback-alias.test.ts`: 4 of 4.
- `pnpm web:e2e`: 40 of 40, then 41 of 41 after the review fixes.
- `pnpm test:integration`: 14 of 14 tasks on the second run. The first failed once in entitlement's "never grants past the limit, however many recordings run at once" (a pool connection timeout while the other packages ran). This stage does not touch it; alone it passed 32 of 32, and the full run passed after.

**Reviews** (architecture, security, test, database: no critical or high)

- Mediums fixed:
  - the tests could pick before React had attached the handlers: the select's `data-ready`, waited for;
  - the keyboard test could not fail if the arrow keys sent the form: it counts the POSTs now;
  - ADR 0040 named a later stage of the plan that the repository does not record: removed.
- Medium, not in the commit: Next.js generates `apps/web/AGENTS.md` on `next dev` (a setting of `next.config`). It stays untracked (Stage 28's entry).
- Lows fixed:
  - the redirect is decided when the config loads, at `next dev` or `next build`, so a deployment's build must use its own `WEB_BASE_URL` (ADR 0040);
  - "before the proxy and the routes", not "before anything else";
  - the comments on the `has` type and on reading `WEB_BASE_URL` without Zod (a bad value means no redirect);
  - the keyboard tests are skipped on macOS, where the arrow keys open the menu;
  - the button is tested with JavaScript too;
  - more unit cases: `127.0.0.10`, a base URL without a port;
  - the no-JavaScript test uses `test.use`.

**Deferred**

- A component test of the switcher's pointer and keyboard logic (an arrow key, then the pointer, then a pick is not reachable from Playwright).
- Entitlement's concurrent-recording integration test can time out on a connection while the other packages run.
- `[::1]` is not redirected: Next.js's host match cannot read a bracketed address.
- The switcher keeps the path only, not the query, when it sends the viewer back (as before).
- Editing `next.config.ts` stopped a running `pnpm web:dev`: Next.js restarts on a config change, and the wrapper ended with it. Start it again after pulling.

## Stage 37: shadcn/ui (2026-12-29)

**What changed**

- shadcn/ui through its CLI (4.24.1) in the monorepo setup: `components.json` in `packages/ui` and `apps/web` (ADR 0041).
- `packages/ui/src/components/`: `Button`, `Card`, `Alert`, `Badge`, `Input`, `Label`, `Checkbox` (Radix), `NativeSelect` from the registry, and the page frame composed from them (`app-frame.tsx`). `src/lib/utils.ts` holds `cn`, and `src/styles/globals.css` the base layer. The hand-written `button`, `card`, `feedback`, `form`, `layout` and `cn` files are gone.
- The theme file generates shadcn's variables.
  - The colour keys are shadcn's names: `card` and `popover` (was `surface`), `destructive` (was `danger`), and new `secondary`, `accent`, `destructive-foreground`. `radius.xl` and `text.xs` are new.
  - `themeCss` writes `:root` and `@theme inline`.
  - The Keycloak stylesheet was regenerated: same values, renamed variables.
- `theme/no-literal-styles` allows arbitrary variants (`[&_svg]:`, `data-[state=open]:`). The utility after them must still be a token class.
- `apps/web` and `web-core` use the new components and variants:
  - `danger` → `destructive`, `primary` → `default`, `secondary` → `outline`;
  - `Select` → `NativeSelect`;
  - the checkbox reports through `onCheckedChange`;
  - badges are `secondary`, the old neutral look.
- The production CSP allows one style attribute by its hash (`style-src-attr 'unsafe-hashes'`): the hidden form input that Radix renders next to the checkbox.
- New dependencies, pinned: `radix-ui` 1.10.0, `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.7.3, `lucide-react` 1.96.0, `tw-animate-css` 1.5.0.
- Handbook:
  - ADR 0041, with ADR 0016 and 0025 amended and the ADR index row;
  - `using-the-foundation.md` (the theme section);
  - `architecture.md`;
  - the `ui` and `design-tokens` READMEs.

**Decisions**

- `NativeSelect`, not Radix's `Select`: a real `<select>`, so the switchers work without JavaScript (ADR 0025, 0040).
- `CardTitle` is an `h2`: shadcn's `div` broke the page's headings, and the e2e tests that look for them.
- The frame is not shadcn's `Sidebar`. That component sets `--sidebar-width` in a style attribute, uses arbitrary `calc()` widths and writes its own cookie (read with `shadcn view sidebar`).
- No shadow token, so no shadows: the ui test asserts that Tailwind's defaults are gone.
- The CLI's `import { cn } from "cn"` and the `cn` and `radix-ui` packages it added to the app were removed. `radix-ui` 1.10.1 was younger than the 3-day release age.
- Allow the checkbox's style attribute by hash rather than give up Radix's checkbox: the hash allows that one attribute and nothing else.

**Checks**

- `pnpm verify`: OK.
- `pnpm ui:test`: 8 of 8 (theme swap, axe).
- `pnpm web:e2e`, first run: 9 failures, from two causes.
  - `CardTitle` was a `div`, so the headings were missing.
  - The CSP refused the checkbox's hidden input.
  - After both fixes: 41 of 41.
- `pnpm test:integration`: OK.
- `pnpm images:scan`: OK (no CRITICAL with a fix).
- `pnpm audit --audit-level high`: no known vulnerabilities.

**Reviews** (architecture, security, test, database: no critical or high)

- Architecture, medium fixed: `shadcn add` writes a registry item's `cssVars` into `styles/globals.css` as literal colours, and ESLint does not read CSS. `packages/ui/test/stylesheets.test.ts` now refuses literal values and own variables in the package's CSS.
- Test, mediums fixed:
  - the fixture's `primary-foreground` equalled its `background`, so a wrong class could pass: changed, and a test asserts all fixture colours differ;
  - the destructive alert's description colour: a gallery specimen;
  - `Button`'s default type, `CardTitle` as `h2`, `Alert`'s roles: `packages/ui/test/semantics.test.tsx`;
  - value-carrying variants (`max-[var(--bp)]:`, `supports-[…]:`) passed the rule: refused now, with valid cases for every form the components use.
- Lows fixed:
  - the unused `Separator` and the empty `./hooks/*` export are removed;
  - `tw-animate-css` is a dependency, not a dev dependency, and ADR 0041 says why it stays;
  - ADR 0041 now states that the CLI runs in `packages/ui` only, that there is no dark set yet, and that the frame's names would clash with shadcn's `Sidebar`;
  - `csp-checkbox.test.tsx` renders the real checkbox and checks the hash;
  - the CSP tests check that style elements still need the nonce and that `next dev` has no `style-src-attr`;
  - ADR 0041 notes browsers without `style-src-attr` (display only);
  - ADR 0016's Radix item is marked done, and `architecture.md` names the `:root` variables and the hashed attribute;
  - the rule tests no longer use the retired names `text-danger` and `bg-surface`.
- Lows not changed:
  - the hashed style could hide an injected element, which needs an HTML injection first;
  - the gallery leaves out some states (unchecked checkbox, `size="sm"`, focus rings, line heights): deferred;
  - the source-hash test catches only edits made during the run, and CI's clean git status covers the rest: now said in a comment.

**Deferred**

- More gallery states: the unchecked checkbox, `NativeSelect size="sm"`, focus rings (`ring`), hover (`accent`), line heights.
- The frame's names `Sidebar` and `SidebarHeading` clash with shadcn's `Sidebar`: for the stage that reworks the layouts.
- After the reviews' fixes, the first `pnpm verify` timed out in three `tooling/scripts` tests (5-second limit; the install had cleared the cache, so every package ran at once). This stage does not touch them, and the second run passed. `pnpm ui:test` and `pnpm web:e2e` passed again too.
- `images:scan` reports HIGH CVE-2026-124747 in alpine 3.25.0's `busybox`, fixed in 1.38.0-r12. It is in the base image, not from this stage.
- The shadcn docs do not name Next.js 16; that the setup works with 16.5 rests on our own checks.
- A Radix update that changes the hidden input's style needs a new hash in `apps/web/src/server/csp.ts`; the e2e tests name it.

## Stage 38: public pages and the landing page (2026-12-29)

**What changed**

- Two frames, by Next.js route group (ADR 0042).
  - `(public)/`: a header (the product's name, links to the landing page's sections, the language, signing in) and a footer. No sidebar.
  - `(app)/`: the signed-in app's header and collapsible sidebar (ADR 0025).
  - The root layout keeps only the document and its providers.
- The landing page at `/`, with placeholder content in every locale:
  - a hero with "Get started" and "Sign in";
  - six features with lucide icons;
  - three pricing tiers;
  - the footer.
- The app's home moved to `/app`: the viewer's tenants, or the form to make one, and the placeholder cards.
  - "/" redirects a signed-in viewer there.
  - The sign-in links return there, the sidebar's "Home" points there, and the proxy protects it.
- A missing page answers in the public frame. A tenant the viewer may not see answers in the app's frame (`(app)/not-found.tsx`), with the same text. Each group has an `error.tsx`.
- `CardTitle` takes `asChild`, for `h3` cards inside a section.
- `lucide-react` 1.96.0 (as in `@workspace/ui`) is a dependency of the web app.
- Changed tests:
  - `layout.spec.ts`:
    - the landing page: no sidebar, its sections, the hero's links, the footer, axe;
    - a missing page;
    - `/app` and the redirect from "/";
    - the public pages on a phone;
    - the sidebar tests run in the app area, and signing out ends on the landing page, which has no menu;
  - `self-service.spec.ts` starts from the landing page's call to action;
  - `language.spec.ts`, `login.spec.ts` and `tenants.spec.ts` follow `/app`, and scope "Sign in" to the header, now that the hero has one too;
  - `navigation.test.ts`: "Home" is `/app`.
- Handbook:
  - ADR 0042, with ADR 0025 amended and the ADR index row;
  - `using-the-foundation.md`;
  - `getting-started.md`;
  - `glossary.md`.

**Decisions**

- A signed-in user lands on `/app`. Rejected:
  - one "/" for both frames, where the layout would depend on the session;
  - straight to a tenant (several, or none and the form).
- The existing language switcher stays in both headers, as it is: it is working code from Stage 36, not a stub, and its tests (a switch on a public page, followed by Keycloak) need it there. Its shadcn rebuild and the theme toggle come in Stages 39 and 40.
- The pricing tiers are placeholder text, not the entitlement service's plans, and the page says so: no business logic in the frontend.
- The hero's two links both start the sign-in: there is no self-registration yet (docs/future-work.md).

**Checks**

- `pnpm verify`: OK.
- `pnpm web:e2e`: 43 of 44 on the first run, then 44 of 44. The failure was the new landing test counting the tiers' own list items; it now counts the direct children.
- `pnpm ui:test`: OK.
- `pnpm test:integration`: OK.

**Reviews** (architecture, security, test, database: no critical or high)

- Architecture, mediums fixed:
  - the root `not-found.tsx` copied the public frame: both now use `_shell/public-frame.tsx`;
  - the sign-in link and the proxy's protected paths repeated `/app` by hand: `SIGN_IN_HREF` and `PROTECTED_PATHS` live next to `APP_HOME` in `src/lib/navigation.ts`, and a unit test holds them to it.
- Test, mediums fixed, with new e2e checks:
  - a signed-in viewer on a missing page gets "Open the app";
  - a tenant the viewer may not see, and one that does not exist, answer the same in the app's frame with the way back to `/app`;
  - the landing page in German, on a phone, with axe;
  - the section links from another public page.
- Lows fixed:
  - the proxy's 303 for `/app`;
  - the `?login=failed` alert;
  - the pricing buttons' links and the footer's text;
  - `currentUser` is wrapped in React's `cache`, so a layout and its page read the session once;
  - ADR 0042 names "Open the app", the app frame's two signed-out cases (an invitation link without a token, an error) and the extra hop of a refused `returnTo`;
  - the comments of `app-shell.tsx`, `card.tsx`, the logout route and `new-tenant.ts`;
  - ADR 0025's note on its frame;
  - the pricing note says that the tiers are examples, not the product's plans.
- After the fixes, `pnpm web:e2e` first failed 3 of 47, all in the new checks: the link's text is "Back to the start page", and Next.js's route announcer is an alert of its own, so the alert checks look inside `main`. Then 47 of 47.
- Lows not changed:
  - the error boundaries have no test of their own (they re-export the root one, which shows no detail);
  - the language switcher still drops the query when it sends the viewer back, so a switch on an invitation link loses its token (deferred since Stage 36).

**Deferred**

- A test of the error boundaries inside each frame.
- The switcher keeping the query (Stage 36's deferred item; it matters now for invitation links).

## Stage 39: dark and light mode (2026-12-29)

**What changed**

- `tokens.json` gains `colorDark`, with the same keys as `color` (ADR 0043). `themeCss` writes it as `.dark { … }` after `:root`, so every colour class follows the `dark` class. The default dark set is zinc greys with a lighter blue; its pairs pass WCAG AA, including the ones shadcn's `dark:` classes make (`destructive/60`, `input/30`).
- `next-themes` 0.4.6 (pinned), set up as in shadcn/ui's dark mode guide for Next.js:
  - the root layout uses its provider directly, and passes `attribute="class"`, `defaultTheme="system"`, `enableSystem`, `disableTransitionOnChange` and the request's CSP nonce;
  - `<html>` has `suppressHydrationWarning`.
  - Its inline script sets the class before the content is parsed, so there is no flash. The choice is kept in localStorage.
- `_shell/theme-toggle.tsx` sits in the header of both layouts. It is shadcn's DropdownMenu with a sun or moon icon button labelled "Theme" and a radio group (Light, Dark, System), in English and German. `modal={false}`, because a modal menu's scroll lock adds a style element that the CSP refuses.
- `packages/ui`: DropdownMenu from `shadcn@4.24.1 add dropdown-menu`, adapted to the theme rule:
  - the `cn` import (the CLI had added an npm package `cn`, now removed);
  - `min-w-32`;
  - no shadows;
  - no classes that read Radix's runtime variables.
  - The index exports the parts the app uses.
- The Keycloak login stylesheet takes the light colours only, so it is unchanged.
- Tests:
  - `design-tokens`: the `.dark` block; `colorDark`'s schema; the login stylesheet does not change with the dark set.
  - `ui:test`:
    - every component in both modes, with the default and the fixture theme, with dark values where a `dark:` class changes one;
    - axe in both modes;
    - the fixture's dark colours are distinct and differ from its light ones.
  - `e2e/theme.spec.ts`:
    - a dark system is dark before the header is parsed, with the dark colours, and passes axe;
    - choosing Dark applies at once, survives a reload and follows into the app area; System follows the device again;
    - Light wins over a dark system;
    - the menu's colours in both modes, and axe on the open menu;
    - the keyboard;
    - German;
    - no CSP violations.
- Handbook:
  - ADR 0043, with ADR 0041 amended and the ADR index row;
  - `using-the-foundation.md` (Change the theme; the deferred row);
  - `architecture.md`;
  - the READMEs of `design-tokens` and `ui` (including the CLI's `hooks` alias).

**Decisions**

- The choice lives in localStorage, through next-themes, not in a cookie: the server never needs it. Rejected: a cookie, where the server would render the class and next-themes would fight it.
- System is the default.
- The toggle is a radio group, so the choice is announced. Rejected: plain items.
- The Keycloak login page stays light: it cannot read the app's choice, and the task asked to keep it as it is.
- Without JavaScript the page is light. Rejected: media queries in the generated CSS, because shadcn's `dark:` classes follow the class only, and the page would be half dark.
- The menu's content renders only in the browser, into a portal, so the static gallery cannot show it. It is listed in `SHOWN_IN_THE_APP` and checked in `e2e/theme.spec.ts`. axe's `region` rule is left out only for the open menu, which a portal puts outside the landmarks.

**Checks**

- `pnpm verify`: OK.
- `pnpm ui:test`: on the first run, 1 failure in a new check. The default theme's input grey is the same in both modes, which is allowed, so the check now covers the fixture only. Then OK.
- `pnpm web:e2e`, first runs: 2 failures, then 1, all in the new spec.
  - Four "Get started" links: the hero's is the first.
  - axe's `region` on the portalled menu.
  - Contrast measured during the menu's fade-in: the test waits for its animations to end.
  - Then 52 of 52.
- The checks can fail: a run without the nonce on next-themes failed 3 tests with CSP violations (`tenants.spec.ts` and both first-paint tests).
- After the review fixes:
  - `pnpm verify`: first failed on `check:deps`, because a layout may not import `src/server/`. `requestNonce` moved to `src/lib/request-nonce.ts`; then OK.
  - `pnpm web:e2e`: 53 of 53.
  - `pnpm ui:test`: OK.

**Reviews** (architecture, security, test, database: no critical or high)

- Database: nothing to review; the choice never reaches the server.
- Security, lows:
  - fixed: the layout took any `x-nonce` header, and on prefetches, which the proxy skips, that is the client's. `requestNonce` takes only the proxy's shape, with a unit test;
  - recorded: the nonce in the page's React data. ADR 0043 says why it is harmless while every page renders per request, and that a cached page must not carry one.
- Test, mediums fixed:
  - the no-flash check covered dark only: a light page must never get `dark` (after load, after a reload, with Light chosen on a dark device);
  - System followed the device only at load: the test now changes the device's mode with the page open, both ways;
  - the highlighted item in dark mode: its colours are the dark `accent` pair, and axe runs on it.
- Test, lows fixed:
  - contexts are the `page` fixture's (`test.use` per describe), so Playwright closes them;
  - every console error and uncaught exception of the app's pages fails the tests, not only CSP violations;
  - the icon follows the mode;
  - `@theme inline` holds no dark value;
  - a Keycloak assertion that could fail in a copy for no reason is gone.
- Architecture, mediums fixed: ADR 0043 amends 0016 (the nonce reaches next-themes) and 0042 (the menu in both headers), with the links back.
- Architecture, lows:
  - fixed: the provider wrapper only passed props on (next-themes is a client module already), so the layout uses next-themes directly;
  - fixed: two comments wrapped badly;
  - noted: DropdownMenu's unexported parts. The index says that exporting one needs its specimen and `dark` values.

**Deferred**

- Dark mode without JavaScript (the page is light, and the toggle does nothing).
- The Keycloak login page in dark mode: it cannot read the app's choice.
- A test that the open menu's content follows a theme swap, too: CI's swap run covers `ui:test` only, and the menu's content is checked in the web app's e2e tests with the default theme.

## Stage 40: the language menu (2026-12-29)

**What changed**

- The header's language switcher is shadcn/ui's DropdownMenu, in both layouts (ADR 0044):
  - a ghost button with lucide's `Languages` icon and the current language's name, called "Language: English" for screen readers;
  - a radio group of the locales, each named in itself and marked with its `lang`;
  - no flags.
- Picking applies the language through the same hidden form to `POST /preferences/locale`, so Stage 36's fix holds: the cookie, the 303 back, Keycloak's `ui_locales` and the `localhost` origin. Picking the current language sends nothing.
- The keyboard is Radix's: Enter or Space opens, the arrows move without sending, Enter picks, Escape closes.
- Without JavaScript, the old form (NativeSelect and "Change language") is inside `<noscript>`.
- Tests:
  - `language.spec.ts`, rewritten for the menu:
    - picking on a public page, the login page and the app area;
    - names, radios, `lang` and choice; no images; axe on the open menu;
    - the keyboard;
    - picking the current language;
    - `127.0.0.1`;
  - `layout.spec.ts` and `login-theme.spec.ts` use the menu; the no-JavaScript test is unchanged and passes with the `<noscript>` form;
  - `support.ts`: `languageButton` and `pickLanguage`.
- Handbook:
  - ADR 0044, with ADR 0040, 0041 and 0042 amended and the ADR index row;
  - `using-the-foundation.md`: the switcher, the web app line, and the deferred table, which now links [future work](future-work.md), in its introduction and in a row of its own;
  - the README's status line: through Stage 40.

**Decisions**

- A DropdownMenu with a radio group, not shadcn's Select: picking a language is an action, and a listbox commits its value on every arrow key unless it is opened first.
- The form stays the way the choice reaches the server. Rejected: switching on the client with `router.refresh()`, which would not work without JavaScript.
- `<noscript>` keeps the switcher working without JavaScript, as `layout.spec.ts` requires.

**Checks**

- `pnpm web:e2e`: 54 of 54 on the first run, and again after the review fixes.
- `pnpm verify` and `pnpm test:integration`: OK. `packages/ui` did not change.

**Reviews** (architecture, security, test, database: no critical, high or medium besides the test review's two)

- Database and security: none. The security review notes that a switcher that kept the query would carry tokens through the redirect, so that change needs a review of its own.
- Test, mediums fixed:
  - `messages.test.ts`: every locale names exactly the supported locales, with the same names, so a new locale without its name fails;
  - after switching to German, the menu still lists "English" and "Deutsch".
- Test, lows fixed:
  - one icon, lucide's `lucide-languages`, and no image;
  - `lang` on the button's name (en, then de) and on both items;
  - with JavaScript, the `<noscript>` select and button are absent;
  - after the arrow keys and Escape, the URL and the language are unchanged once the network is idle.
- Architecture, lows fixed:
  - the ADR headers: 0041 is amended by 0044, and 0044 names 0041;
  - ADR 0044 says `data-ready` moved to the menu button;
  - the deferred table drops "self-service sign-up" (done in ADR 0039; public self-registration is in the future-work row) and gains the switcher's query string.
- Architecture, noted: `data-ready` is the same four lines in the language and theme menus; two copies do not justify a shared hook.

**Deferred**

- The `<noscript>` fallback tested in the app area too (it is tested on the landing page).
- The switcher keeping the query string, with a security review (since Stage 36).
- The menu's button without JavaScript, which does nothing next to the `<noscript>` form.

## Stage 41: the language switch keeps the query string (2026-12-29)

**What changed**

- The language switcher sends the page's path with its query string back, in the menu's form and in the `<noscript>` form (ADR 0045). Switching the language on an invitation link keeps its token.
- `safeReturnTo` (`apps/web/src/server/cookies.ts`), used by the switch and by login, accepts only a same-origin relative path and returns its resolved form. Newly refused: control characters (`/\t/host` would become `//host`) and dot segments that leave `//host` as the path (`/.//host`).
- Tests:
  - `cookies.test.ts`: the accepted paths with query and fragment, the resolved form, and the attack cases (other schemes, protocol-relative URLs, backslashes, tabs, line breaks, NUL, DEL, dot segments);
  - `language.spec.ts`: switching on a public page with a query and on an invitation link keeps the URL;
  - `layout.spec.ts`: the `<noscript>` form keeps an invitation link in the app area; the route answers the attack cases and an over-long path with a 303 home, keeps an encoded line break encoded and only in `Location`, and keeps a query and fragment;
  - `bff.test.ts`: login returns to the resolved path, and home for dot segments, tabs and line breaks.
- A `returnTo` over 2048 characters now switches the language and returns home; it was a 422.
- The invitation page's referrer policy is `same-origin` (ADR 0035 amended). Under `no-referrer` its forms posted with `Origin: null`, so the language switch there was refused with 403; the new e2e tests found it. The token still never reaches another site in a Referer.
- Handbook: ADR 0045, with ADR 0009, 0040 and 0044 amended and the ADR index row; `using-the-foundation.md` describes the way back, and the deferred table loses the query-string row; the README's status line: through Stage 41.

**Decisions**

- One check for every return path, by origin, not an allowlist of pages that may keep their query.
- The fragment is not sent; the browser keeps it.
- No Suspense boundary around `useSearchParams`: every page is rendered per request. ADR 0045 says a static page would need one.
- The invitation page's referrer policy is `same-origin`, not an exception for `Origin: null` on the route.

**Checks**

- `pnpm web:e2e`: the first run found the 403 on the invitation page (2 failed, 54 passed); 56 of 56 after the fix, and again after the review fixes.
- `pnpm verify` and `pnpm test:integration`: OK.

**Reviews** (architecture, security, test, database: no critical or high)

- Database: none. Security: no critical, high or medium; no accepted value leaves the origin or splits a header.
- Architecture, mediums fixed:
  - an over-long `returnTo` broke the switch with a 422; `safeReturnTo` now sends it home;
  - this entry gains its reviews and what is deferred.
- Test, medium fixed: the `<noscript>` form is tested to keep an invitation link's token, in the app area.
- Lows fixed:
  - ADR 0009 is amended by 0045, for the login's check;
  - ADR 0045 and the switcher say how the query is written again, and why no Suspense boundary is needed;
  - ADR 0045 says a page should not take a secret in its query, now that the header repeats the query;
  - the login integration test covers the new attack cases and the resolved form;
  - the route test checks the status and headers of the raw line break and the over-long path, and the second switch's URL.
- Security, second pass over the length cap and `same-origin` (no critical, high or medium), lows fixed:
  - the cap also applies to the encoded path, so a short value that encodes long cannot make `Location` huge;
  - ADR 0045 and `using-the-foundation.md` say that a proxy or CDN in front of the app must leave `Referer` out of its access logs, because requests from the invitation page now carry the token there to this site.

**Deferred**

- Nothing new. Of Stage 40's items, the `<noscript>` form in the app area is tested here; the menu buttons without JavaScript are Stage 42's.

## Stage 42: the system's colour scheme without JavaScript (2026-12-29)

**What changed**

- Without JavaScript the pages follow the system's colour scheme as a whole (ADR 0046):
  - `themeCss` writes the dark set again inside `@media (prefers-color-scheme: dark)` on `:root:not(.light)`, and `color-scheme` with each set;
  - the `dark` variant (`packages/ui/src/styles/globals.css`) has the same second branch, so shadcn's `dark:` styles follow too, never half dark;
  - with JavaScript, next-themes' `light` or `dark` class decides, as before.
- No control that needs a script is shown without one (Tailwind's `noscript:`):
  - the theme menu's button, the language menu's button (the `<noscript>` form stays) and the sidebar's toggle are hidden;
  - the sidebar stays open (`noscript:flex`). `Sidebar` collapses with the `hidden` class instead of the attribute, which Tailwind's base styles hide with `!important`.
- The Keycloak login page takes the theme's dark colours on a dark system. PatternFly's text colour for light surfaces now points at the theme's foreground: the e2e contrast check found the language select's near-black text on the dark card.
- Without JavaScript the tenant switcher's select is hidden and its tenants are links; an error page's retry button is hidden and a link loads the page again (`ErrorFallback`'s new `retryHref`, from `useCurrentPath`, now shared with the language switch); the signed-in area shows a `<noscript>` notice that its forms need JavaScript.
- The font lists of the theme file allow spaces, not line breaks or tabs.
- Tests:
  - `tokens.test.ts` and `keycloak.test.ts`: the dark blocks, every colour, `color-scheme`, a change to the dark set, the committed sheet;
  - `theme.spec.tsx` (ui): every component and axe also for a page without a class on a light and a dark system, and for `light` on a dark system; with the old variant these fail (checked);
  - `stylesheets.test.ts`: `:root` may name a selector, not a block;
  - `app-shell.test.tsx`: the collapsed state as a class, and the `noscript:` classes;
  - e2e `theme.spec.ts`: without JavaScript on a dark and a light device, the colours, an outline button's `dark:` border, `color-scheme`, and no theme button; with JavaScript, Light on a dark device turns `dark:` off;
  - e2e `layout.spec.ts`: without JavaScript the app area hides the three buttons and shows the collapsed sidebar and the language form;
  - e2e `login-theme.spec.ts`: the login page on a light and on a dark device, with axe's contrast check.
- Handbook: ADR 0046, with ADR 0026, 0041, 0043 and 0044 amended and the ADR index row; `using-the-foundation.md` (the theme paragraph; "dark mode without JavaScript" leaves the deferred table), `architecture.md`, the READMEs of `design-tokens` and `ui`; the README's status line: through Stage 42.

**Decisions**

- Follow the system rather than a consistent light theme: one media query and one variant branch do it cleanly.
- Hide the buttons with `@media (scripting: none)` rather than render them after mount, which would make the header jump.
- Keep the sidebar open without JavaScript rather than give its toggle a server route.
- The login page follows the system; the app's stored choice is out of its reach.
- The signed-in area's forms keep calling the JSON API from the browser and need JavaScript; a notice says so. Rejected: a second, plain-form write path for every action.

**Checks**

- `pnpm web:e2e`: 60 of 60 after the review fixes. The first runs found the Keycloak select's contrast in dark mode, that `page.evaluate` and axe cannot run without JavaScript, and that Playwright's text matching skips `<noscript>` content.
- `pnpm ui:test`: 26 of 26; with the variant's media branch removed, the 4 no-class dark runs fail.
- `pnpm verify`, `pnpm test:integration`: OK.

**Reviews** (architecture, security, test, database: no critical or high)

- Database: none. Security: no critical, high or medium.
- Architecture, mediums fixed:
  - the tenant switcher did nothing without JavaScript, and ADR 0041 said it worked: it now shows links there, and ADR 0041 says so;
  - ADR 0025 is amended by 0046, both ways;
  - this entry gains its checks, reviews and Deferred section;
  - ADR 0046 no longer cites ADR 0016 for the forms; it records the decision and the notice itself.
- Architecture, lows fixed: the error page's retry without JavaScript; notes in ADR 0043 and 0026 where 0046 changed them; the two copies of the dark selector name each other; a stale comment in `css.ts`.
- Test, mediums fixed: the login page's fields and select are checked for the theme's surface and text, and axe runs with a filled field; the no-JS landing page also checks its heading's colour, and the gallery's axe runs cover the components (the app's own markup has no `dark:` classes besides the hidden theme icons).
- Test, lows fixed: the app area without JavaScript on a phone and on a dark device; the language button hidden on the landing page too; the light block keeps a changed dark colour out; a `Sidebar` unit test in packages/ui.
- Security, lows fixed: `Sidebar`'s `className` says that a display class must go under a variant; font lists refuse line breaks and tabs.

**Deferred**

- Nothing new.

## Stage 43: test gaps and image packages (2026-12-29)

**What changed**

- Open menus in `pnpm ui:test` (ADR 0047):
  - `test-browser/open-menu.tsx` holds a menu open (label, separator, radio group), shaped like the app's theme and language menus;
  - the test bundles it with rolldown (1.4.0, a new development dependency of `packages/ui`, already in the lockfile) and runs it in the page;
  - with the theme file and the fixture theme, in light mode, dark mode and light mode on a dark system, it checks the menu's surface, text, border, corners, label, separator, the chosen item and a focused item's accent colours, plus axe;
  - `SHOWN_IN_THE_APP` is gone from the gallery.
- Error boundaries: `apps/web/test/error-boundaries.test.tsx` checks:
  - that every directory with a layout (the root, `(app)`, `(public)`) has an `error.tsx` and shows the root boundary;
  - each boundary in English and German: the alert, the retry button and the `<noscript>` link to the same path and query, with no detail of the error;
  - that retrying calls Next.js's `retry`.
- The error pages retry with `retry` instead of `reset`. The installed Next.js 16.5.3 documentation says `reset` renders the boundary's children again without fetching, so after a failure in a server component "Try again" showed the same failure.
- e2e `layout.spec.ts`: a test of its own switches the language without JavaScript on a tenant page in the app's frame, and back.
- Images:
  - every service image, `examples/sample` and `tooling/service-template` move to `node:26.15.1-alpine` (pinned by digest);
  - their final stage, now named `runtime`, first runs `apk upgrade --no-cache`, which fixes busybox's CVE-2026-124747;
  - `pnpm images:scan` builds that stage with `--no-cache-filter runtime`, so the upgrade is never an old cached layer;
  - `pnpm check:workflows` refuses a Dockerfile without the `runtime` stage or, on Alpine, without the upgrade as its first step.
- docs/future-work.md E: an error page for the root layout (`global-error.tsx`), to be reviewed on 2027-03-31. The reviews found that an error in the root layout falls to Next.js's built-in page. That gap is older than Stage 36, outside this stage's items.
- Handbook:
  - ADR 0047;
  - amendment notes in ADR 0018, 0042, 0043 and 0046;
  - the ADR index row;
  - `using-the-foundation.md` (the theme steps);
  - the `ui` README;
  - the README's status line: through Stage 43.

**Decisions**

- busybox, re-checked on 2026-12-29: no fixed node image exists. `node:26.15.0-alpine` and the newest, `node:26.15.1-alpine` (Alpine 3.25.1), both ship busybox 1.38.0-r9, while Alpine 3.25's repository has 1.38.0-r13. So the images bring their Alpine packages up to date on the pinned base.
  - Rejected: the time-boxed scan exception, which would ship a vulnerable busybox while a fixed one is available.
  - Rejected: pinning the busybox version, because Alpine removes superseded versions.
  - Rejected: upgrading busybox only.
  - The scan gate is unchanged.
- The error boundaries are tested as components, not with a failing route in e2e. No page fails on a request a test can make, and a route that fails on purpose would ship in the production build.
- The open menu is rendered by the real components in a browser. Rejected: a static render outside the portal.
- The no-JavaScript language form in the app area was already tested on the invitation page (Stage 41), and Stage 42 tested that it is shown. A switch on a tenant page now tests it in the main frame too.

**Checks**

- `pnpm verify`: OK.
- `pnpm ui:test`: 38 of 38, 12 of them new, and 21 passed with 1 skipped with the fixture copied over `tokens.json` as CI does. With the menu's surface class changed (`bg-popover` to `bg-card`) the new style tests fail (checked).
- The error-boundary unit tests: 9 of 9. With `reset` again, the retry test fails (checked).
- `pnpm test:integration`: 14 of 14 tasks.
- `pnpm web:e2e`: 61 of 61.
- `pnpm images:scan`: six images on Alpine 3.25.1, with 0 CRITICAL and 0 HIGH (before: 3 HIGH each). The upgrade step ran fresh in every build.
- `pnpm check:template`: OK.
- `pnpm copy:drill`: OK.

**Reviews** (architecture, security, test, database: no critical or high)

- Database: none. Migrations still run from the same image.
- Architecture, mediums fixed:
  - a reused builder would keep the upgrade's cached layer, so the scan builds the final stage without the cache;
  - the check that the fixture theme differs did not cover the menu's values, so the menu's checks are now `Expectation`s in `MENU_PARTS` and that check covers them.
- Architecture, lows fixed:
  - every listed menu part must be rendered;
  - the menu parts can carry `dark` values;
  - the root layout's gap is in future-work E;
  - the ADR says "with the props Next.js passes", not "as Next.js does".
- Architecture, low kept: ADR 0047 holds two test decisions and one image decision, which it says so; ADR 0018 points to it.
- Security, lows fixed:
  - the cached upgrade layer (as above);
  - ADR 0047 says apk checks the packages' signatures with the pinned base's keys.
- Test, mediums fixed:
  - the open menu is waited for until placed and opaque before axe runs;
  - `check:workflows` now guards the upgrade and the stage name, with unit tests, and so does the scan's build-argument function.
- Test, lows fixed:
  - an unfocused item has no accent;
  - the fixture covers the menu's tokens;
  - the parts must be rendered;
  - the language switch has its own test;
  - a clearer test name;
  - the error's digest must not show.

**Deferred**

- Nothing of this stage's items. Stage 38's deferred error-boundary test and the busybox findings (Stage 11) are closed.
- Recorded: future-work E, the root layout's error page, an older gap the reviews found.

## Stage 44: email service (2026-12-30)

First of seven stages of one task (email, toasts, settings, app shell, members, two-factor authentication, consistency). The task's reference screenshots did not reach the session, so the stages follow the written list.

**Already there**

- The notification service with its SMTP sender, the queue of notification emails with backoff and a `failed` state, en and de texts, and the invitation and welcome emails.

**What changed**

- The port `EmailSender` with two adapters, Resend (HTTP API) and SMTP. `emailProvider(config)` chooses: Resend only when `RESEND_API_KEY` is set.
- `packages/email-layout`: one mobile-friendly layout, HTML and plain text, from `tokens.json`. Every email uses it.
- Migrations `1767300000000` to `1767300000002`: the table `system_emails` and the column `email_deliveries.failure` (additive; its check is validated in a transaction of its own).
- System emails queued with states: the welcome email, and the templates for two-factor enabled and disabled and recovery codes regenerated (used from the two-factor stage on).
- The invitation is still sent at once, now with up to three tries and a recorded state.
- Keycloak: an email theme (password reset, en and de) generated from the layout, and its mail server set to the same provider, on existing realms too.
- Local choice in one place, `tooling/scripts/src/infra/email-provider.ts`, from `RESEND_API_KEY` and `RESEND_EMAIL_FROM` in `.env`.
- Handbook: ADR 0048, notes in ADR 0021, 0026, 0035 and 0039, and the pages and READMEs that mention emails.

**Decisions** (ADR 0048)

- Keycloak sends the password reset itself through the same provider, because it hands its action link to nobody.
- The invitation is not queued: its link is a secret (ADR 0035).
- Resend with `fetch`, no SDK.

**Checks**

- `pnpm verify`: OK.
- `pnpm infra:test`: 68 of 68. Keycloak sends the German reset email in the shared layout, read in Mailpit; its mail server is changed back from another provider.
- `pnpm test:integration`: 14 of 14 tasks.
- `pnpm web:e2e`: 61 of 61.
- `pnpm images:scan`: OK, no CRITICAL vulnerability with a fix.
- `pnpm copy:drill`: OK, run before the review fixes.
- Not checked: sending through the real Resend, by HTTP or SMTP. It needs the owner's API key and a verified domain.

**Reviews** (architecture, security, database, test: no critical)

- Test, highs fixed:
  - the welcome email's e2e test read Mailpit once, though the email is now queued: it polls;
  - nothing proved on PostgreSQL that a failed system email waits: now it is neither listed nor taken before its time.
- Test, mediums fixed: the HTML part and sender name in Mailpit, a refused login, a request without an answer, the time a slow attempt takes, the log of a failed invitation, and Keycloak's whole mail settings.
- Database, mediums fixed:
  - a missing column fails before the send, not after it;
  - the new check on `email_deliveries` is added `NOT VALID` and validated in its own migration.
- Architecture, mediums fixed: one SMTP send takes at most 20 seconds, and the web app waits longer than the tenancy service for an invitation.
- Lows fixed: the real invitation limit with Resend, the comments on the notification contract, the architecture table, the notes on what Resend sees, and test cleanup.
- Found by the tests: a mail server without TLS made emails fail for good; it is now a configuration error and retried.

**Deferred**

- Retention of `system_emails`, with the notifications and deliveries (ADR 0021).
- A tool that sends a given-up email again.
- The two-factor emails have no caller until the two-factor stage.

## Stage 45: toasts (2026-12-30)

**Already there**

- Every form showed its own result in an alert, and mapped statuses to messages by itself. No toast library.

**What changed**

- `Toaster` and `toast` in `packages/ui`: Sonner 2.0.8 through shadcn/ui, styled only by token classes; success, warning and error, closed after six seconds, by a button or by the keyboard.
- `tokens.json` gains `success` and `warning`, light and dark.
- `useToasts()` in the web app: one helper that turns a failed request into "what did not happen, and why" in the user's language.
- A `code` in problem details (additive). The tenancy service sends `already-invited`, `daily-limit`, `plan-limit`, `slug-taken` and `has-tenant`, the access service `last-owner` and `name-taken`; the web app's server passes the code on.
- Wired: inviting and withdrawing, changing a member's role and removing, creating, editing and deleting roles, the billing buttons, the email switch, making a tenant, accepting an invitation.
- Actions that said nothing when they worked now do: a withdrawn invitation, a removed member, a deleted role, a changed subscription.
- A refused invitation, role change, role name or new tenant now says which cause it was; before, one text named two.
- The member and invitation lists are read again after a refusal too.

**Decisions** (ADR 0049)

- Field problems stay at the field, load failures stay in the panel.
- Sonner's one fixed stylesheet is allowed in the Content-Security-Policy by its hash, guarded by a unit test.
- Profile, settings, password-reset and two-factor actions get their toasts in the stages that build them.

**Checks**

- `pnpm verify`: OK.
- `pnpm ui:test`: 44 of 44, toasts with both themes, light and dark, axe included.
- `pnpm test:integration`: 14 of 14 tasks.
- `pnpm web:e2e`: 65 of 65.
- `pnpm images:scan`: OK, no CRITICAL vulnerability with a fix. `pnpm copy:drill`: OK.

**Reviews** (architecture, security, database, test: no critical or high; the fixes below were checked by the suites, not reviewed again)

- Found by the e2e tests: Sonner adds its style element empty and fills it then, and the browser refused the empty one. The policy now allows the empty text by its hash too.
- Architecture, mediums fixed:
  - the web app's server passed the code of a 409 only: now of every refusal it maps;
  - member and invitation lists were not read again after a refusal;
  - some messages named a wrong cause, or two: `last-owner`, `name-taken`, `slug-taken` and `has-tenant` tell them apart.
- Architecture, lows fixed: the shape of a code is checked where it is made and published in the API; the helper has no unused `warning`; a taken address name is said at its field; notes in older ADRs.
- Test, mediums fixed: every success toast is asserted, a toast outlives a navigation, taken names stay at the field, the helper has a table test of every reason in both languages. A toast does not wait for focus that arrives by Tab alone; ADR 0049 now says so.
- Test, lows fixed: the page's clock instead of a sleep, the uncoded conflict.
- Database, low fixed: two invitations of one address at once.

**Deferred**

- Database, low: a connection or statement timeout under extreme load is a 500, not a 503 (older than this stage).
- Test, low: more toasts than Sonner shows at once.

## Stage 46: settings area (2026-12-30)

**Already there**

- An account page with the user's ID; the email switch and the button that cancels the subscription on the tenant page; language and theme in the header; Keycloak's own styled pages; the email service (Stage 44) and toasts (Stage 45).
- No page to change a name or a password, no settings navigation, no dialog for a destructive action.
- The task names reference screenshots. None reached this session, so the pages follow the written list.

**What changed**

- `/t/{slug}/settings/{general,profile,security,danger-zone}`, and the same for the account under `/account`, with a sidebar of their own: icons, a mark on the page shown, the danger zone in red, and Back in the header.
- Profile: a full name to change, saved in Keycloak through the backend-for-frontend, and the email address, read-only with the reason. Save is off until something valid changed.
- Security: a button that sends the user the email with the link to a new password, through the notification service (`POST /me/password-reset-emails`): one a minute, five a day.
- Danger zone: ending the subscription, moved from the billing panel, behind shadcn/ui's AlertDialog.
- Keycloak: the client `notification-service`, a user profile in which only administrators change address and username, and the account roles of the realm file's users. `pnpm infra:up` applies them to a realm that exists.

**Decisions** (ADR 0050)

- The profile goes through Keycloak's Account API with the user's own token, so no service gets a right over users for it.
- The notification service's account has `manage-users`, Keycloak's smallest role for sending the password email. Narrowing it is future work (G).
- No `loading.tsx`: a spinner in the link instead, so the pages work without JavaScript.
- Deleting a tenant or an account does not exist and is not invented: future work (F).

**Checks**

- `pnpm verify`: OK.
- `pnpm ui:test`: 50 of 50.
- `pnpm test:integration`: 14 of 14 tasks.
- `pnpm infra:test`: 71 of 71.
- `pnpm web:e2e`: 75 of 75.
- `pnpm images:scan`: OK, no CRITICAL vulnerability with a fix. `pnpm copy:drill`: OK.

**Reviews** (architecture, security, database, test: no critical or high; the fixes below were checked by the suites, not reviewed again)

- Three reviewers, medium, fixed: a password email whose outcome is unknown (Keycloak did not answer in time) counted as not sent, so the limits did not hold. Now only a definite refusal frees the slot.
- Security, medium, accepted in ADR 0050 and listed as future work: `manage-users` reaches every user of the realm.
- Architecture, mediums fixed: the operation shows as authenticated in the published API; the handbook names the new calls to Keycloak; this entry.
- Test, mediums fixed: a user's own token cannot change their address (asked of Keycloak itself); an older realm gets the service's right back; the form's failures and waiting states; the danger zone with a subscription in dark mode, on a phone and in German.
- Lows fixed: users cannot change their username at Keycloak either; `infra:up` fails when a service account is missing; a lock timeout on the limit's query; every settings page is tested for visitors and non-members; the password test has a user of its own; notes in older ADRs.

**Deferred**

- Security, low: no limit in the web app on profile changes, which cost Keycloak a read and a write (ADR 0050).
- Security, low: user tokens that reach a service could change that user's Keycloak account (future work, G).
- Database, low: no constraint that a password email has a user ID; the only writer always sets it.
- Retention of `system_emails`, the user ID included, with the notifications (ADR 0021).

## Stage 47: app shell (2026-12-30)

**Already there**

- A column of links that collapsed to nothing and was remembered in a cookie; a tenant select on the tenant page; the language and theme menus; the settings area with Back in the header (Stage 46).
- The billing panel on the tenant page, and the rule for which plans can be bought.
- No reference screenshots reached this session, so the frame follows the written list.

**What changed**

- Sidebar: the logo, the workspace with its initials, the workspace select under it, seven items with icons in four groups, a marked item with an edge, the upgrade button, and signing out. Collapsed it shows icons with tooltips; on a phone it is a sheet.
- Header: the page's title, the language with a flag and a code, the theme, and the user's menu with name, address, Profile, Go to workspaces and Sign out.
- New pages: `/t/{slug}/projects`, an empty state for the product to replace, and `/t/{slug}/billing`, with the plan and the subscription. The payment provider sends the browser back to the billing page.
- `GET /api/tenants/{slug}/billing/upgrade` for the upgrade button.
- `packages/ui`: shadcn/ui's Sidebar, Sheet, Tooltip, Avatar and Empty. Our own Sidebar and NavLink are gone.

**Decisions** (ADR 0051)

- shadcn/ui's Sidebar is adapted, not used as it is: its style attributes break our Content-Security-Policy.
- The upgrade button asks from the browser, since the layout stays while the tenant changes.
- Flags are decoration: English has the United Kingdom's, German has Germany's. The language's name is what counts.
- Projects has no data and no permission: an extension point only.
- The task says "workspace", most of the app still says "tenant". The words are aligned in Stage 50.
- Links in the sidebar are `next/link`, so what changes the tenants or the name refreshes the frame.

**Checks**

- `pnpm verify`: OK.
- `pnpm ui:test`: 56 of 56.
- `pnpm test:integration`: 14 of 14 tasks. `pnpm copy:drill`: OK. Both ran before the review fixes, which change the web app, its tests and documents only.
- `pnpm web:e2e`: 82 of 82, with the review fixes.
- CI failed twice on a new check, both times with Linux's wider fonts only: without JavaScript the header was too wide for a phone, and at 320 pixels the form for a new role was. Both wrap now, and the check uses wide fonts on every system.
- `pnpm images:scan`: not run; no Dockerfile or dependency of a service changed. CI runs it.

**Reviews** (architecture, security, database, test: no critical, one high, fixed; the fixes were checked by the suites, not reviewed again)

- Architecture, high, fixed: after creating a first tenant or accepting an invitation the sidebar did not know the new tenant until a reload. Two e2e checks failed before the fix and pass after it.
- Architecture, mediums fixed: a tenant that is not in the list is never replaced by the viewer's first; ADR 0051 says how old the frame's data can be; notes in ADRs 0025 and 0046; this entry.
- Test, mediums fixed: races and time limits in the new e2e tests; the upgrade button is there when axe runs; a long name, address and workspace; the frame when a service does not answer. The missing loading screens are a decision (ADR 0050, 0051).
- Lows fixed: billing is deployed before the web app (ADR 0051); the upgrade request's real frequency; the status in the billing README; one text per page name; the skip link, the arrow of the user menu and the menu on a phone are tested.

**Deferred**

- Security, low: the header stops waiting for Keycloak after two seconds, but the call runs on for up to ten (accepted in ADR 0051).
- Architecture, low: the upgrade button can stay for five minutes after a purchase (accepted in ADR 0051).
- Architecture, low: the settings import `tenantViewer` from the tenant pages' folder.
- "Tenant" becomes "workspace" in the app's texts in Stage 50.

## Stage 48: members (2026-12-30)

**Already there**

- The join date (`since`) in the members API; changing roles and removing members, with toasts.
- Invitations by email through the notification service: create, list, withdraw, a link that works once for seven days, a daily limit.
- No reference screenshots reached this session, so the page follows the written list.

**What changed**

- "Team members": the total, initials, name and address together, "(you)", the join date and role badges. Removing a member asks for confirmation.
- "Invite member" opens a dialog with an address and a role. The member joins with that role.
- "Invitations": a card of its own for the pending ones, with an empty state.
- Access: `POST /v1/tenants/{id}/assignment-checks`. Tenancy: a role on invitations, names and addresses in the members list.
- Keycloak: the client `directory-service`, which may view users and nothing else.
- `packages/ui`: shadcn/ui's Dialog.

**Decisions** (ADR 0052)

- Access decides about the role twice: at the invitation, and again when it is accepted.
- Names are read live from Keycloak and never stored; the list works without them.
- Members stay on the tenant's page; the sidebar leads to their card.
- The new field of `tenancy.member.added.v1` is optional, but its consumers must be updated first.

**Checks**

- `pnpm verify`: OK.
- `pnpm test:integration`: 14 of 14 tasks. `pnpm copy:drill`: OK.
- `pnpm web:e2e`: 84 of 84. `pnpm infra:test`: 72 of 72. `pnpm ui:test`: 62 of 62.
- `pnpm images:scan`: not run; no Dockerfile or dependency of a service changed. CI runs it.
- All of them ran with the review fixes.

**Reviews** (architecture, security, database, test: no critical or high; the fixes were checked by the suites, not reviewed again)

- Test and security, fixed: an answer of Keycloak that is no JSON could put a part of a name into the log. The log has fixed reasons only.
- Architecture, mediums fixed: ADR 0052 says when a strict version 1 event may get a field, against ADR 0036, and how to roll back; the activity no longer says "Member role given" when access refused the role.
- Test, mediums fixed: the error states, German, the waiting state of the dialog (sent once), and axe and the phone width with an invitation and a field error on the page.
- Lows fixed: after a failure nobody waits for Keycloak for ten seconds; the dialog says when the roles could not be loaded; the lock on the offered role, roles of other tenants and system roles are tested; the permission's text names what it shows; the handbook's architecture page.

**Deferred**

- Security, low: `tenancy.invitation.created.v1` does not name the offered role, so the audit trail shows it only when the invitation is accepted.
- Security, low: the inviter's own rights are read without a lock when the role is given, as they always were for giving a role.
- Architecture, low: changing a role reads the members list, names included, to check one member.

## Stage 49: two-factor authentication (2026-12-30)

**Already there**

- The texts of the three security emails and their queue (Stage 44), without a sender.
- The security page with the password email, Keycloak's brute-force protection, and the login theme's colours.
- No reference screenshots reached this session, so the pages follow the written list.

**What changed**

- A card "Two-factor authentication" on the security page: Enabled or Not enabled, setting it up, the recovery codes left with a warning when few or none are, new codes, and turning it off. Each destructive step asks first.
- Keycloak's pages in the app's theme: QR code, setup key with a copy button and the code field on one page; recovery codes to copy or download; a choice between app and recovery code that works from the keyboard.
- The notification service emails the user when it is turned on or off and when the recovery codes are new.
- The realm: recovery codes at sign-in, 10 failed attempts instead of 30, the record of credential changes, and `view-events` for `notification-service`. `pnpm infra:up` applies them to an existing realm.
- Fixed on the way, on Keycloak's own page: the username beside the code field had no label and too little contrast in dark mode, and its tooltip made the page wider than a phone.
- Fixed on the way, in every dialog: opened again while it was still closing, its overlay could end up in front of it, and no button could be clicked.

**Decisions** (ADR 0053)

- Setting up and seeing the codes happen on Keycloak's pages, because the secrets must not pass through our servers. Everything else is in the app.
- The emails are made from Keycloak's record of events, so closing the browser does not prevent one.
- Turning it off needs a sign-in within the last 5 minutes.

**Checks**

- `pnpm verify`: OK.
- `pnpm test:integration`: 14 of 14 tasks. `pnpm copy:drill`: OK.
- `pnpm web:e2e`: 86 of 86. `pnpm infra:test`: 75 of 75. `pnpm ui:test`: 62 of 62.
- `pnpm images:scan`: not run; no Dockerfile or dependency of a service changed. CI runs it.
- All of them ran with the review fixes. The dialog fix came after the integration tests and the copy drill; it changes two class names.
- By hand, once: wrong recovery codes count towards the lock, and an administrator's deletion leaves no event in Keycloak.

**Reviews** (architecture, security, database, test: no critical, one high; the fixes were checked by the suites, not reviewed again)

- Architecture, high, fixed: an hour after a setup the user would have been told about "new recovery codes" that were the setup's own. The loop now remembers what it has decided.
- Database, security and architecture, medium, fixed: one notice that could not be queued held up everybody's. It now waits by itself.
- Architecture, medium, fixed: ADR 0053 said that an administrator's changes are told. They are not, and it says so now.
- Test, mediums fixed: the lock after exactly ten codes, the renewal of the recent sign-in, the failed and refused ways of turning it off, and axe, German and the keyboard in the dialogs.
- Lows fixed: upper-case user IDs, how long the sent emails must be kept, a neutral message after new codes, and the kinds of failure in the log.

**Deferred**

- Security: no email when an administrator changes a user's second factor, or when only the recovery codes are removed ([future work H](future-work.md)).
- Security, low: whoever writes a link can choose which of the results the page says; it shows the real state beside it.
- Security, low: that Keycloak asks for a new sign-in after 5 minutes is checked as a setting, not by waiting.
- Architecture, low: the service stops only after the lookup it is in, and with two replicas the logged number of queued notices can be too high.

## Stage 50: consistency and the feature list (2026-12-30)

Last of the seven stages that began with Stage 44.

**Already there**

- The frame, the settings navigation, cards, the theme from one file, and axe checks in light and dark in most browser tests.
- No reference screenshots reached this session, so the look follows the written list.

**What changed**

- One part for what repeats: a page header, form fields from shadcn/ui's `Field`, a role badge, status badges and an empty state. Every page of the app area uses them.
- The app and its emails say "workspace" ("Arbeitsbereich"). Code, APIs, events and the handbook keep "tenant".
- Deleting a role asks first.
- The workspace select is named "Switch workspace", because a group of the sidebar is already called "Workspace".
- `apps/web/e2e/pages.spec.ts` measures that titles, cards, fields and buttons are alike on all pages.

**Decisions** (ADR 0054)

- Users read "workspace"; contracts are not renamed.
- What takes something away for good asks first. Withdrawing an invitation does not: one can invite again.

**The feature list** (files under `apps/web/e2e` unless a path is given)

| Area                                 | Result                                           | Evidence                                                                                |
| ------------------------------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Email service                        | Done; sending through the real Resend is not run | `services/notification/test`, `packages/email-layout`, `self-service.spec.ts`, ADR 0048 |
| Toasts                               | Done                                             | `toasts.spec.ts`, `apps/web/test/use-toasts.test.tsx`, ADR 0049                         |
| Settings area                        | Done                                             | `settings.spec.ts`, ADR 0050                                                            |
| Deleting a workspace or an account   | Not done: neither exists in the foundation       | [Future work F](future-work.md)                                                         |
| App shell                            | Done                                             | `shell.spec.ts`, `layout.spec.ts`, `language.spec.ts`, ADR 0051                         |
| Members                              | Done                                             | `members.spec.ts`, ADR 0052                                                             |
| Two-factor authentication            | Done, with the setup on Keycloak's pages         | `two-factor.spec.ts`, ADR 0053                                                          |
| One look                             | Done from the written list                       | `pages.spec.ts`, ADR 0054                                                               |
| Match with the reference screenshots | Not done: there was nothing to compare with      | None                                                                                    |
| Loading states                       | Done without `loading.tsx`                       | A spinner in the link, texts in the panels, waiting buttons (ADR 0050)                  |

**Checks**

- `pnpm verify`: OK.
- `pnpm web:e2e`: 89 of 89. `pnpm ui:test`: 62 of 62.
- `pnpm test:integration`: 14 of 14 tasks. `pnpm copy:drill`: OK.
- `pnpm infra:test` and `pnpm images:scan`: not run; no realm, Dockerfile or dependency changed. CI runs them.
- All of them ran with the review fixes.

**Reviews** (architecture, security, database, test: no critical or high; the fixes were checked by the suites, not reviewed again)

- Architecture, medium, and security, low, fixed: ADR 0054 claimed more than was true about questions before destructive actions and about empty states.
- Test, mediums fixed: no test failed when a text said "tenant" again, the comparison of buttons was too loose, and the badges' looks were not tested.
- Lows fixed: the header of the "Not found" page, the profile's texts about who sees a name, cancelling the question before a role goes, and waits in the new browser test.

**Deferred**

- Database, low: Resend can refuse to repeat an email whose text changed between two tries. An email that was waiting for a retry while this version is deployed may be marked as failed.
- A comparison with the reference screenshots, once they are available.

## One Keycloak at a time in CI (2026-12-30)

The CI run on `main` after Stage 50 (52761416484) failed, though the pull request's run had passed. Only the pull request's run was looked at before the stage was reported as done.

**What was found**

- One job failed, "Integration tests (Testcontainers, Keycloak)": in both of its packages, Keycloak was not ready within 180 s.
- It was the only failure of this job in the 24 runs looked at (10 on `main`, 14 on pull requests). In the other 23, the whole test step took 48 to 78 s, with the image pull and the tests.
- That runner was slow before any test ran: `pnpm install` took 11.2 s, against 1.9 to 5.5 s in passing runs. The job added to it by starting two Keycloaks at once on 2 vCPUs.
- Measured on a development machine, with two cores at quarter speed: one Keycloak was ready after 97 s, two at once after 184 and 200 s.

**What changed**

- The job runs `packages/auth` and `apps/web` one after the other. No test, limit or readiness check changed. Two outdated comments in their Vitest configs are corrected.

**Decisions** (ADR 0055)

- Less load instead of a higher limit or a retry.

**Checks**

- `pnpm verify`: OK.
- The job's two steps, run locally in the same order: `packages/auth` 14 of 14 tests (28.5 s), `apps/web` 30 of 30 (28.7 s).
- The CI run on `main` after the merge cannot be recorded here; it is checked before this is reported as done.

**Reviews** (architecture, security, database, test: no critical or high)

- Architecture, mediums fixed: this entry claimed a green `main` before the merge, and ADR 0055 said more about slow runners than was measured.
- Lows fixed: how the measurement was made, the rule for a further package with a Keycloak, and the comments.

**Deferred**

- Test, low: nothing enforces that a new package with a Keycloak gets a step of its own.

## Checking the CI run on `main` after a merge (2026-12-30)

**What changed**

- ADR 0014 and `CLAUDE.md`: after every merge, Claude waits for the CI run of the merge commit on `main`, reads its result, and reports its link and result. The next stage starts only when it is green.
- When that run is red, Claude stops all other work, diagnoses by reading only, and reports to the user. It neither runs it again nor starts a fix by itself.

**Decisions** (the user's, amending ADR 0014)

- The hook does not change: `gh run list` and `gh run view` were allowed already, and `gh run rerun` stays refused.

**Checks**

- `pnpm verify`: OK. Documents only, so no other suite was run locally.

**Reviews** (architecture, security, database, test: no critical, high or medium)

- The lows were left for the next entry, since this change was to hold the rule and nothing else.

**Deferred**

- The rule is a working agreement; the hook cannot check it.

## Stage 51: gaps in the check of the run on `main` (2026-12-30)

First of ten stages of one task: the work left before and after v1.0.0. Hosting is not part of it.

**Already there**

- The rule itself, and a test that `gh run view` is allowed and `gh run rerun` refused.

**What changed**

- ADR 0014 and `CLAUDE.md` say what a cancelled run on `main` means: neither green nor red. The run of the latest commit on `main` counts instead.
- Tests: the hook allows `gh run list` and `gh run view` as the rule uses them, and refuses `gh run rerun` (also with `--failed`), `cancel` and `delete`.
- The handbook's working process names the step.

**Decisions**

- A cancelled run without a later one is reported to the user, since Claude may not start it again.

**Checks**

- `pnpm verify`: OK. Documents and one unit test file only, so no other suite was run locally.

**Reviews** (architecture, security, database, test: no critical, high or medium)

- Lows fixed: the handbook's CI row leaves out the runs on `main`, a sentence in the entry above pointed at nothing, and the test of refused `gh` commands accepted a second reason that never occurs.

**Deferred**

- Security, optional: `.claude/settings.json` has no deny rule for `gh run rerun`, `cancel` and `delete`, so only the hook refuses them. Settings are the user's to change.

## Stage 52: content of the release 1.0.0 (2026-12-31)

**Already there**

- 39 pending changesets, none of them `major`, so the next version would have been 0.1.0.
- The root `CHANGELOG.md` up to Stage 14, and the release check (`pnpm release:check-tag`).

**What changed**

- `minimatch` 11.0.28 (GHSA-p9q2-3w37-w9wr, fixed in 11.0.25), with its own two dependencies. Nothing else in the lockfile moved.
- A `major` changeset: `pnpm changeset version` makes every package 1.0.0.
- `CHANGELOG.md`: Stages 15 to 51 by area, how to upgrade a copy with every new setting, and the known limitations at v1.0.0.
- The handbook no longer lists the role at invite time as deferred; Stage 48 did it.

**Decisions**

- The versions are not raised yet: that is the last change before the tag, so a fix from the live email test (Stage 53) still belongs to 1.0.0.
- 11.0.28 instead of the newest `minimatch`: it is the newest one older than three days (`minimumReleaseAge`).

**Checks**

- `pnpm verify`, `pnpm test:integration` (the migration tool uses `minimatch`): OK. `pnpm audit`: no known vulnerability.
- `pnpm copy:drill`: OK. In its throwaway copy the versions became 1.0.0 and the check accepted `v1.0.0`. Here, still at 0.0.0, the check refuses that tag.

**Reviews** (architecture, security, database, test: no critical)

- Architecture and database, high, fixed: the upgrade steps left out a product's own services, which would have refused tenancy's new event field `origin` and answered 503 for every new tenant.
- Mediums fixed: the steps are in the order they must run; the Keycloak settings that are not in the realm file, billing's database, the loss of audit records and the renamed variants are named; the limitations say more about tokens and the audit trail.
- Lows fixed: more limitations, whose secret each setting is, and the locks of three migrations.

**Deferred**

- Test, medium: the copy drill checks the tag of the version it made, not that the version is the expected one. Its printed version was read by eye here.

## Stage 53: Resend live test, and the versions of 1.0.0 (2026-12-31)

**Already there**

- The Resend adapter behind the provider port, tested against a fake of its API (Stage 44).

**What changed**

- `pnpm resend:check` (new): the notification service's emails through the real Resend, with the key and sender of `.env`, to `delivered@resend.dev` and `bounced@resend.dev` only. Never in CI. No app code changed.
- "Resend is not tested live" has left the known limitations.
- `pnpm changeset version`: every package is 1.0.0, the changesets became package changelogs. The tag is the user's to push.

**Decisions**

- The live test takes its settings from `.env` through its own command, so `pnpm test:integration` and CI never send an email.
- An email that bounces stays `sent`, as ADR 0048 decided: the provider took it.

**Checks**

- First run: Resend refused every email, 403 `validation_error`, "The <sender domain> domain is not verified. Please, add and verify your domain on https://resend.com/domains". Nothing was sent; queued emails stayed `queued`. The user then set a sender of a verified domain.
- `pnpm resend:check`: 14 of 14. Every system email and the invitation, in English and German, is `sent`; a bounce counts as `sent`; a repeated email is taken once (the same id at Resend); one that Resend refuses for good is `failed`; a refused key (401) leaves the email waiting.
- In the browser, once, in English, on the local stack, by a script that is not kept: two invitations, a password reset (Keycloak through Resend's SMTP) and the welcome email. Resend reports `delivered` for all to the first address and `bounced` for the second. The invitation link joined the workspace, and the reset link set a new password.
- The layout of the invitation and a security notice, rendered in Chromium, was looked at in both languages.
- `pnpm verify`, `pnpm test:integration` (14 of 14 tasks), `pnpm copy:drill` and `pnpm web:e2e`: OK. `pnpm release:check-tag v1.0.0` accepts the tag.

**Reviews** (architecture, security, database, test: no critical or high)

- Test and database, mediums fixed: a refused key and a repeated email could have passed for another reason; both now check what Resend answered.
- Architecture, medium fixed: this entry lacked the results of the other suites.
- Lows fixed: the live test needs a switch that only `pnpm resend:check` sets; ADR 0048 names the refused 409; outdated lines in the changelog, ADR 0018 and the README.

**Deferred**

- Security, low: a release that stops halfway cannot run again for the same version; the way out is the next version, never a moved tag.
- Security, low: the release workflow does not check that CI passed on the tagged commit. Whoever tags waits for the green run on `main` first.
- Unverified until the first tag: what GHCR answers for an image that was never published. If it is not one of the answers `images.ts` knows, the release stops before it publishes anything.

## Stage 54: Claude may push a release tag the user confirmed (2026-12-31)

**Already there**

- The push guard refused every push of a tag. It did not look at `git tag` at all, so moving or deleting a local tag passed.

**What changed**

- New rule by the user (ADR 0014, CLAUDE.md): when a tag is needed, Claude stops, gives a short checklist to try by hand, and waits. It pushes the tag only after the user wrote to push that exact tag. One confirmation covers one tag name on one commit.
- The guard allows two forms: `git tag -a v<major>.<minor>.<patch> <full commit hash> -m <text>` and `git push origin v<major>.<minor>.<patch>`. Each must be a command of its own, run from the project's root. It refuses both when the tag exists already or when that cannot be read. It refuses every other writing `git tag`, tag push and `git update-ref` on tags, and a fetch or pull that can move tags.
- ADR 0018, the changesets README and the architecture page say the same.
- Both lookups on GitHub, for tags and for merged stage branches, now also read an `origin` written as `git@<ssh alias>:owner/name`. Without it the guard refused every such command in a clone like the user's; so the deletion form of ADR 0030 works there now, too.

**Decisions**

- The commit is given as its full hash, so the tag lands on the commit the user confirmed and not on what `HEAD` or a branch is by then.
- The guard cannot see the confirmation. It is a safety net; the rule is the confirmation.
- `.claude/settings.json` is unchanged: no new allow rule for tags.
- The tag `v1.0.0` belongs on the merge commit of Stage 53. This stage adds a changeset, so `main` after it already holds a change of the next version.

**Checks**

- `pnpm verify`: OK. The real hook, asked without running a command: creating `v1.0.0` passes, pushing it is refused while the tag is not there.
- That question also showed what the unit tests could not: the lookup did not understand this clone's `origin`, and would have refused a confirmed tag.

**Reviews** (architecture, security, database, test: no critical or high)

- Security, medium fixed: `env -C <dir> git push …` and `command cd <dir> && git push …` got past the check of the directory, for stage branches before this stage too. Refused for both.
- Architecture, mediums fixed: the rule now says what to check before asking for a tag, and to compare the tag's commit with the confirmed one before pushing.
- Test, mediums fixed: moving tags with fetch or pull is refused; a tag created by a git that another git runs, and the lookup against a real repository, are tested.
- Lows fixed: configuration includes are refused, an abbreviated `--stdin`, the time limit has a test, outdated lines in the ADRs.

**Deferred**

- The comment in `release.yml` still says that only a person pushes the tag. Workflow files change only with the user's approval, and the user did not name this one.
- Security, low, for the user to decide: an `ask` rule for `git push origin v*` in `.claude/settings.json` would make the tool itself ask before a tag is pushed.
- Security, low: git configuration set through the environment of a stage push (`GIT_CONFIG_GLOBAL`, `XDG_CONFIG_HOME`) is not refused; the tag forms are safe from it, since they stand alone.
- Architecture, low: the helpers that read `origin` are in `branch-pull-requests.ts`, though both lookups use them.

## Stage 55: a test that failed in a fresh copy (2026-12-31)

Found by the user, trying the commit meant for `v1.0.0` by hand: in a fresh copy on Windows, the first `pnpm verify` failed in one test of the web app, "are the root one in each frame, so each frame shows the root's message".

**Cause**

- The test loaded the five error pages at the same moment. It asked for the root's page by its full path, and the frames ask for the same file as `/src/app/error.tsx`. When both requests are open and Vitest has no cached copy yet, the later answer discards the page already loaded and loads it again. Some frames then hold the first copy and the root is the second: the same code, but two function objects.
- Only a run in which Vitest has no valid cached copy of the page (`node_modules/.vitest-cache`) can fail, such as the first run of a fresh copy, and only when the answers come in an unlucky order, as on a busy computer. Drive letter, slashes, letter case and the folder's name make no difference (all tried), nor does `project:init`.
- The app is not affected: Next.js builds it without this loader.

**What changed**

- The test loads the pages one after the other, the root first. What it compares is unchanged.
- The changelogs hold Stages 54 and 55 as part of 1.0.0, and the changeset of Stage 54 is gone. The test fix is only in the root changelog, which tells copies what to port.

**Decisions**

- The tag `v1.0.0`, not created yet, is now meant for the merge commit of this stage, so that a fresh copy passes. The user confirms it anew for that commit. This replaces the decision of Stage 54.
- The change of Stage 54 is therefore part of 1.0.0: its changeset became an entry in the changelogs, as `pnpm changeset version` would have made it. No changeset is pending at the tag.

**Checks**

- With an empty cache for each run and that one answer 100 ms late, before the fix: 10 of 10 runs failed with the user's message, here and in the user's copy. After it: 30 of 30 passed, and 20 of 20 without the delay.
- `pnpm verify`, `pnpm test:integration` (14 of 14 tasks) and `pnpm release:check-tag v1.0.0`: OK. `pnpm copy:drill` on Windows, a real fresh copy without a cache: OK. `pnpm web:e2e` was not run here, because the user's test copy was running; CI runs it in full.

**Reviews** (architecture, security, database, test: no critical, high or medium)

- Test: the cause and the fix were confirmed in the code of Vite and Vitest; no other test loads a file under two addresses.
- Lows fixed: wording of this entry, and the reason for deferring `glob`.

**Deferred**

- **CI never runs on Windows.** Every job, the copy drill included, runs on Ubuntu; on Windows the suites and the drill run only by hand on the developer's machine. This failure was not one of Windows itself: by the loader's code it can happen on Linux too, though CI has not shown it.
- `pnpm audit` reports a moderate advisory for `glob` 14.0.9 (GHSA-ph72-6qx5-m2gq, fixed in 15.0.5), through `node-pg-migrate` and `@sentry/node`. CI fails only from high on. Neither path calls it here: migrations do not set `useGlob`, and no Sentry bundler plugin is used. Update when the two packages take 15.0.5 or later.

## Stage 56: Turkish (2027-01-01)

Stage A of the user's task "members, roles and activity" (seven stages, A to G; the log numbers them 56 to 62).

**Already there**

- The web app's key test, the email templates' types, and tests that compare Keycloak's theme with the web app's languages.

**What changed**

- Turkish (`tr`) in the web app, every email, Keycloak's login pages and emails, the language menu (flag and `TR`), and the services that take a language.
- Four migrations of the notification service widen the checks of the stored language, one table each and then the validation.
- The placeholder prices of the public page come from `Intl` in the reader's language, as dates and numbers do.
- The language rule is in `CLAUDE.md` and ADR 0056. The key test now also compares each message's arguments and formats every message once per language. Keycloak's texts have the same checks.
- The browser tests go through Turkish: public page, login with a wrong and a right password, the app and its dates, axe and a phone's width on the settings and the app's pages.

**Decisions**

- ADR 0056. Services still do not translate problems: they send a code, and the web app has the words.
- A password is "şifre" in our Turkish texts, the word Keycloak's own pages use.

**Checks**

- `pnpm verify`, `pnpm infra:test` (the Turkish login page and password email on a running Keycloak), the notification service's `test:integration`, and `pnpm web:e2e` (91 tests).
- The first browser run failed on the word for a password (above), and once more before it on the types of a new test; both are fixed.

**Reviews**

- Architecture, security, database and test reviewers: no critical or high finding.
- Fixed: one migration took three tables' locks together, so a slow email could block all three; the upgrade order and the way back were not written down (an older notification service loses Turkish emails for good); ADR 0016 still named two languages; number and money formatting, broken messages, Keycloak's placeholders and two of the three widened checks had no test.
- Not changed: an avatar's initials are made without the reader's language, so "ilker" gives I. The language of a name is not known.

**Deferred**

- A native speaker should read the Turkish and German texts before a product is public.

## Stage 57: permissions of members, and one owner (2027-01-01)

Stage B of the user's task "members, roles and activity": an audit of the server first, before the pages change.

**Already there**

- Every endpoint for roles and members checked a permission, without escalation, and the last owner stayed.

**What changed**

- Gaps closed on the server: listing invitations needs `tenancy.members.manage`; nobody can make another owner; a role cannot be named like a system role; every member reads the members and the roles without a role.
- Access keeps who is a member, from tenancy's events. A migration of tenancy announces the existing members once (`tenancy.member.confirmed.v1`).
- New endpoints: the caller's own permissions (access), and sending an invitation again (tenancy). The web app reads the permissions in one place, `permissionsOf`.
- The web app refuses to change or remove the only owner before any step is done. Before, the first steps stayed.
- The tenant page shows the invitations and the invite button only to who may manage members, and offers the owner role to nobody.

**Decisions**

- ADR 0057, with the table of every endpoint and its permission. No new permission.
- Ownership is the system role. A role that holds every permission is allowed, and its holder is not an owner.

**Checks**

- `pnpm verify`, `test:integration` of access (59) and tenancy (79), and `pnpm web:e2e` (91).
- The first browser run failed in two member tests: they opened the page before the event of the new member had arrived. The steps now try again.

**Reviews**

- Architecture, security, database and test reviewers: no critical finding. One high, fixed: a test of the audit service still expected every event of tenancy to be recorded.
- Fixed: a removed person could read names again after an outage or a rollback of access (the list now asks tenancy's own memberships, and an older service's change ends the right); the confirmation filled the audit trail and locked one table more than needed; a removal it overtook left the member blocked from roles; a role change in the web app stopped half-way without the permission; the upgrade order and the limits of the migration were not written down; five missing tests.
- Not changed: access itself still gives a role to someone who is not a member (the web app refuses it); names that only resemble "owner" are allowed.

**Deferred**

- The button for sending an invitation again, and the other controls a person may not use, come with Stage 58.
- Passing ownership to another member.

## Stage 58: pages for members, roles and activity (2027-01-01)

Stage C of the user's task "members, roles and activity".

**Already there**

- The three panels, on the overview, and the settings with their own navigation.

**What changed**

- Members, Roles and Activity are pages of a workspace's settings, each with a link that stands out when its page is shown. The sidebar's Members and Roles lead there.
- One gate for the eye: the settings layout reads the user's permissions once, and `<Can>` and `useMay()` leave out what they do not allow: inviting, changing a role, removing, and everything that changes a role or an invitation.
- Roles are a list and a card for a new one. Who may not manage roles sees what each role allows, and no card.
- An open invitation can be sent again.

**Decisions**

- ADR 0058. The gate hides only; the services check every request, as before.
- Offering a role in an invitation needs the right to give roles. Who may only manage members invites without one.

**Checks**

- `pnpm verify` and `pnpm web:e2e` (92 tests).
- The first browser run found a real fault: the spoken name of "Send again" did not contain the words on the button. It also found a test that looked for the members on the overview.

**Reviews**

- Architecture, security, database and test reviewers: no critical or high finding.
- Fixed: a manager of members was offered roles the server always refused; the handbook did not say that the gate works only below its provider; a failed "Send again" did not say that the old link may be gone; missing tests (refusals and German for "Send again", no session, another's workspace, too large a body, roles that could not be loaded); tests that cleaned up only on success.
- Not changed: above 500 role assignments in a workspace the members page can miss a role (known, ADR 0024).

**Deferred**

- Icon buttons in the members table (Stage 59), readable names for permissions (Stage 60), readable sentences on the activity page (Stage 61).

## Stage 59: icon buttons in the members table (2027-01-01)

Stage D of the user's task "members, roles and activity".

**Already there**

- A row with a select and two text buttons, and the question before a removal.

**What changed**

- A member's row has a pencil and a bin, each with a tooltip for the pointer and the keyboard and a name that says whom it concerns. The pencil opens a small dialog for the role.
- The owner's row has neither icon, for anyone.
- `packages/ui` exports shadcn's tooltip; until now only the sidebar used it.

**Decisions**

- ADR 0059: `IconButton` for actions on a row, and the dialog instead of a select in every row.

**Checks**

- `pnpm verify`, `pnpm ui:test` and `pnpm web:e2e` (92 tests).

**Reviews**

- Architecture, security, database and test reviewers: no critical or high finding.
- Fixed: the dialog did not say when the roles could not be loaded; the owner's row was tested only as seen by the owner; ADR 0059 promised more than the code does; removing is a component of its own; tests for the German and Turkish names, for a refused change and for a choice that was not saved.
- Accepted: a workspace with several owners from before ADR 0057 changes them through the access service's API only. Above 500 role assignments the page can miss a role, the owner's too (known, ADR 0024); the services still keep the last owner.

**Deferred**

- Readable names for permissions and roles in every language (Stage 60), readable sentences on the activity page (Stage 61).

## Stage 60: role names and permission labels in every language (2027-01-01)

Stage E of the user's task "members, roles and activity".

**Already there**

- A role with one name, a slug, and a form that listed permission codes.

**What changed**

- A role has a key that never changes and a name in English, German and Turkish. A migration copies the one name into every language. The owner is Owner, Inhaber, Sahip.
- The role form has a tab per language, marks the tabs whose name is not right, opens the first of them on a submit, and can copy the English name.
- Every permission has a label and a description in every language, in the form (by area), in the reader's list and wherever else a role is described. `pnpm service:new` writes them for a new service.
- `packages/ui` has shadcn's tabs.

**Decisions**

- ADR 0060. In short: the column `name` became the key, so the version before runs next to the new one; the labels are texts of the web app, not of the catalog; at most 190 permissions in a role instead of 200, for the size of an event.
- The upgrade order is audit, access, web app (CHANGELOG).
- The Content-Security-Policy allows two more style attributes by their hashes, those of Radix's tabs. A browser test found that the policy refused them.

**Checks**

- `pnpm verify`, `pnpm test:integration`, `pnpm ui:test` (62 tests), `pnpm web:e2e` and `pnpm copy:drill`.

**Reviews**

- Architecture, security, database and test reviewers. No critical finding; two high ones, both in tests and both fixed: a browser test's helper called itself, and a unit test needed the sample's words, which a copy removes.
- Fixed: invisible characters and a system role's name in another language were accepted; an edit in the old form wiped the translations; the unique index folded the Turkish I and İ wrongly and depended on the cluster's collation; the table accepted `null` as a name; compare-and-set ignored the key; the limit of 190 had no test that could fail; the service's "name taken" had no browser test; "Add a locale" did not mention roles.
- Accepted: letters of another script that look like "Owner"; a role an old instance makes during the replacement is outside the unique names until someone edits it; a permission the web app does not know yet is "Another permission", without its code.

**Deferred**

- A later migration that fills the names of roles made during a replacement and requires the column.
- A native speaker should read the German and Turkish labels.
- Readable sentences on the activity page (Stage 61).

## Stage 61: an activity page that says who did what (2027-01-01)

Stage F of the user's task "members, roles and activity".

**Already there**

- A page with the ten latest audit records by kind of event, with ids and codes (Stage 58).

**What changed**

- The page shows the ten latest activities as sentences in the reader's language: who did what, to whom, how long ago and when. It says when it is loading, when there is nothing yet and when it could not be loaded.
- The events about roles and members say who acted: `changedBy` in `access.role.changed.v2`, the new `access.assignments.changed.v2`, and `removedBy` in `tenancy.member.removed.v1`.
- Names come from the members' directory; the audit trail still holds ids only. Who may see the page is unchanged.

**Decisions**

- ADR 0061. In short: three payloads name who acted, instead of an actor in every event; the web app makes the sentences; three kinds of records that repeat another one are left out.
- The upgrade order is audit, entitlement and notification, then access, tenancy and the web app (CHANGELOG).

**Checks**

- `pnpm verify`, `pnpm test:integration`, `pnpm web:e2e` and `pnpm copy:drill`.

**Reviews**

- Architecture, security, database and test reviewers: no critical or high finding.
- Fixed: a role for one resource read like one for the whole workspace; a README said that no event names who acted; access's copy of the event's rules was looser than the contract; nothing tested that the HTTP layer passes the caller as the one who removed, nor that both versions of the event reach the outbox.
- Accepted, and in ADR 0061: roles given before the upgrade are no longer on the page; names are not evidence; two records per role given.
- Accepted: the name of a role is read just before the change, so a rename at the same moment can be missed.
- Seen, not from this stage: the browser tests for members and roles use the sample's permissions, so a copy without the sample has to change them.

**Deferred**

- An actor for the other events (plans, billing, operators by person).
- A role that came with an accepted invitation has no activity of its own.
- A native speaker should read the German and Turkish sentences.

## Stage 62: final check of "members, roles and activity" (2027-01-01)

Stage G of the user's task: every point of it, with its evidence. Documents only: this entry, and sentences of the handbook that Stage 57 had made wrong.

| Point                                                                      | Evidence                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Turkish and the language rule**                                       | [ADR 0056](adr/0056-every-text-in-english-german-and-turkish.md), `CLAUDE.md` ("Languages")                                                                                                                                                                                                                   |
| Web app in Turkish, dates and plural included                              | `apps/web/e2e/language.spec.ts` "Turkish reaches the public page, the login page, the app area and its dates"; `apps/web/test/members-panel.test.tsx` "speaks Turkish, with its dates and its plural"                                                                                                         |
| Emails in Turkish                                                          | `services/notification/test/domain.test.ts` "writes a plan change in each language, …", "carries the link and when it expires, in each language" (invitation), "names the tenant and its owner, in each language, …" (welcome); `system-emails.test.ts` "%s says what changed and what to do otherwise"       |
| Keycloak pages and emails in Turkish                                       | `language.spec.ts` "Turkish reaches the public page, the login page, …"; `tooling/scripts/test-integration/infra.test.ts` (login page and password email of a running Keycloak); `tooling/scripts/test/keycloak-theme.test.ts` "exist in every language, none of them empty, with the same places for values" |
| Flag and short code `TR`                                                   | `language.spec.ts` "Turkish reaches the public page, …" (`TR` and its flag on the button); `apps/web/test/messages.test.ts` "the flags"                                                                                                                                                                       |
| A missing key fails a test                                                 | `apps/web/test/messages.test.ts` "the messages of every locale"                                                                                                                                                                                                                                               |
| **B. Permissions on the server**                                           | [ADR 0057](adr/0057-one-owner-and-what-every-member-may-read.md): the table of endpoints and permissions                                                                                                                                                                                                      |
| 403 for creating, editing and deleting roles, and for giving or taking one | `services/access/test/http.test.ts` "refuses %s with 403, to a member and to a stranger"                                                                                                                                                                                                                      |
| 403 for removing a member                                                  | `services/tenancy/test/http.test.ts` "answers 403 without the permission, before anything changes"                                                                                                                                                                                                            |
| 403 for inviting, cancelling and sending again                             | `services/tenancy/test/http.test.ts` "answers 403 without tenancy.members.manage, …"                                                                                                                                                                                                                          |
| Listing invitations needs the manage permission                            | `services/tenancy/test/http.test.ts` "invites an address, lists it, …": 403 for someone who may only read the members                                                                                                                                                                                         |
| Every member reads roles and members                                       | `services/access/test/http.test.ts` "lets every member read the roles and who holds them, and no stranger"; `services/tenancy/test/http.test.ts` "lists and removes members, each under its own permission"                                                                                                   |
| The same through the web app's own routes                                  | `apps/web/e2e/members.spec.ts` "bob, invited to North and given a role of its own, can do what the role allows and no more"                                                                                                                                                                                   |
| One owner, and nobody makes another                                        | `services/access/test/access.test.ts` "the one owner", "keeps the tenant's last owner…"; `http.test.ts` "refuses to make anyone an owner, the owner's own request included"; an invitation as owner: `members.spec.ts`                                                                                        |
| The caller's permissions from one place                                    | `permissionsOf` in `apps/web/src/server/tenant-data.ts`; `services/access/test/http.test.ts` "tells a caller what they may do themselves, and a stranger nothing"                                                                                                                                             |
| No new permission                                                          | ADR 0057                                                                                                                                                                                                                                                                                                      |
| **C. Pages and navigation**                                                | [ADR 0058](adr/0058-pages-for-members-roles-and-activity-and-one-gate.md)                                                                                                                                                                                                                                     |
| Three pages, the current one marked (`aria-current`), light and dark       | `apps/web/e2e/settings.spec.ts` "the settings have their own navigation, a way back, and mark the page shown", "every settings page passes axe, and fits a phone in every language"                                                                                                                           |
| Members: invitations only for who manages members                          | `apps/web/test/team-pages.test.tsx` "shows a reader the members only", "shows who manages members the invitations too"                                                                                                                                                                                        |
| Roles: the reader's view, and no "New role" section in the page            | `team-pages.test.tsx` "has the list for everyone, and a new role only for who may manage roles"; `roles-panel.test.tsx` "shows who may not manage roles what each one allows, and nothing to change it with"                                                                                                  |
| One gate, and controls hidden, not disabled                                | `apps/web/src/app/_shell/permissions.tsx` (`useMay`, `<Can>`); `members-panel.test.tsx` "shows who holds %o only the controls that allows"; `members.spec.ts`: bob sees no button                                                                                                                             |
| **D. Icon buttons**                                                        | [ADR 0059](adr/0059-icon-buttons-with-tooltips-in-the-members-table.md)                                                                                                                                                                                                                                       |
| Names, and tooltips on hover and on focus                                  | `members-panel.test.tsx` "offers changing the role and removing as icons, named for screen readers"; `members.spec.ts` (`checkIcons`, light and dark)                                                                                                                                                         |
| Nothing on the owner's row                                                 | `members-panel.test.tsx` "offers neither for the owner, whose role stays"                                                                                                                                                                                                                                     |
| **E. Role names and permission labels**                                    | [ADR 0060](adr/0060-role-names-and-permission-labels-in-every-language.md)                                                                                                                                                                                                                                    |
| The migration copies the one name into every language                      | `services/access/test-integration/role-names.test.ts`                                                                                                                                                                                                                                                         |
| A key that never changes                                                   | `services/access/test/domain.test.ts` "edits a role, keeping its id, key and creation time, …"                                                                                                                                                                                                                |
| Tabs, markers, first wrong tab, "Use the same as English"                  | `apps/web/test/role-form.test.ts` "wants a name in every language, and names the first tab with a problem"; `roles-panel.test.tsx`; `apps/web/e2e/tenants.spec.ts` "alice creates a role with several permissions, edits it, and deletes it"                                                                  |
| Names and labels change with the language, with a fallback                 | `tenants.spec.ts` "a role is read in the language of the reader, and so is what it allows"; `role-form.test.ts` "is the one of the language, else of the default language, else the key"                                                                                                                      |
| Every permission has a label and a description                             | `apps/web/test/permissions-messages.test.ts` "exist for every permission of the catalog, and for nothing else"                                                                                                                                                                                                |
| No codes on the page                                                       | `roles-panel.test.tsx` "speaks %s: names, areas and permissions, and never a code to read"                                                                                                                                                                                                                    |
| **F. Activity page**                                                       | [ADR 0061](adr/0061-an-activity-page-that-says-who-did-what.md)                                                                                                                                                                                                                                               |
| Ten latest, newest first                                                   | `apps/web/test/activity.test.ts` "are the first ten, without the records that say the same again"; `apps/web/e2e/activity.spec.ts`                                                                                                                                                                            |
| Who did what, when, in the language                                        | `apps/web/test/activity-panel.test.tsx` "have every sentence in %s, with all its values", "lists who did what, how long ago and when, …"; `activity.spec.ts` in all three languages                                                                                                                           |
| Empty, loading and error                                                   | `team-pages.test.tsx` "says that nothing has happened yet", "is there while the records load, and says so", "says that the records could not be loaded"                                                                                                                                                       |
| Access not widened                                                         | `team-pages.test.tsx` "says so to who may not read it, and no link leads there"; `services/audit/test/http.test.ts` (403); `members.spec.ts`                                                                                                                                                                  |

**Checks**

- `pnpm verify`, `pnpm web:e2e` (93 tests) and `pnpm copy:drill`, on the code of Stage 61's merge. `pnpm test:integration` and CI's `infra:test` last ran for Stage 61; no code has changed since.

**Reviews**

- Architecture, security, database and test reviewers compared the table with the code: no critical or high finding, and every cited test exists.
- Fixed: three rows cited a test that proves less than another one; the handbook said in three places that only an assignment makes a member; the changelog had four upgrade orders and no combined one, and did not mention the limit of 190 permissions; open points were missing below.

**Not done, or open**

- Nobody who speaks German or Turkish natively has read the texts.
- Ownership cannot be passed on. Workspaces from before with several owners keep them. An owner may make a role with every permission: who has it can do everything except be the owner (ADR 0057).
- While a `tenancy.member.removed.v1` is in access's dead letters, the person removed can still read the roles, and use the roles they had, at the services' own APIs (ADR 0057).
- The access service's own API still gives a role to someone who is no member; the web app refuses it. Such a role works at the services' APIs, and the members page does not show it.
- Above 500 role assignments in a workspace, the members page can miss a role (ADR 0024).
- Letters of another script that look like "Owner" are accepted in a role's name; such a role gains no permission (ADR 0060).
- Changes to plans and billing, and what support did, do not name the person on the activity page (ADR 0061).
- Roles given before Stage 61 are not on the activity page, and a role that comes with an invitation has no entry of its own (ADR 0061).
- A later migration should fill the names of roles made during a replacement, and require the column. It must handle a name that another role has taken meanwhile (ADR 0060).
- The browser tests for members and roles use the sample's permissions ("Read notes"). A copy without the sample has to change them: `pnpm copy:drill` does not run the browser tests.
- Nothing of this is in a release: the changes are "Unreleased" in the changelog.

## Stage 63: workspace navigation and the roles form (2027-01-01)

Small corrections after Stages 56 to 62: the three points of the user's task, nothing else.

**What changed**

- Members, Roles and Activity are in the workspace group of the sidebar, at `/t/{slug}/members`, `/roles` and `/activity`. The group "Team" is gone.
- The settings have General, Profile, Security and Danger zone only. Their navigation is close to the sidebar, and the page beside it is wider.
- The role form has a line and more space between the groups of permissions, and a clearer heading for each.
- New: `GET /api/tenants/{slug}/permissions` in the web app, `Separator` in `packages/ui`, and `container.xl` in the theme.

**Evidence**

| Point                                                                | Evidence                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. In the workspace group, each marked                               | `apps/web/test/navigation.test.ts` "links to the shown tenant's pages, in groups", "marks one item on %s: %s"; `apps/web/e2e/shell.spec.ts` "the sidebar names the workspace, groups its pages and marks the one shown, …"                                                                            |
| 1. The highlight in light and dark, in every language                | `shell.spec.ts` "the frame and its pages pass axe and fit a phone, in every language"                                                                                                                                                                                                                 |
| 1. In the phone's sheet                                              | `shell.spec.ts` "on a phone the sidebar is a sheet: …"                                                                                                                                                                                                                                                |
| 1. Activity only for who may read it; the reader's view of the roles | `apps/web/test/shell.test.tsx` "has the members and roles for everyone, and the activity once the viewer may read it"; `apps/web/e2e/members.spec.ts` "bob, invited to North and given a role of its own, can do what the role allows and no more"                                                    |
| 2. Only General, Profile, Security and Danger zone                   | `apps/web/test/settings-pages.test.tsx` "has General, Profile, Security and Danger zone, and nothing else"; `settings.test.ts` "have four sections, and no members, roles or activity"; `apps/web/e2e/settings.spec.ts` "the settings have their own navigation, a way back, and mark the page shown" |
| 2. Close to the sidebar, and wider                                   | `settings.spec.ts` "the settings stand close to the sidebar, and are wider than the other pages" (1280, 1920 and 360 pixels, in light mode); "every settings page passes axe, and fits a phone in every language" (light and dark, with the highlight)                                                |
| 3. A line, space and a clear heading for each group                  | `apps/web/test/roles-panel.test.tsx` "has a line between the areas of permissions, which screen readers skip"; `apps/web/e2e/tenants.spec.ts` "a role is read in the language of the reader, and so is what it allows" (space and heading); `packages/ui/test-browser/gallery.tsx` (`Separator`)      |
| Every text in three languages                                        | `apps/web/test/messages.test.ts` "the messages of every locale"                                                                                                                                                                                                                                       |

**Decisions** ([ADR 0062](adr/0062-members-roles-and-activity-in-the-sidebar.md))

- The pages' addresses moved with their links. The old ones, never in a release, have no redirect.
- The sidebar asks for the user's permissions from the browser, since its layout stays while the workspace changes.

**Checks**

- `pnpm verify`, `pnpm web:e2e` (94 tests), `pnpm ui:test` (62), `pnpm test:integration` and `pnpm copy:drill`: green. After the last two, only texts, comments and browser tests changed.
- Looked at by eye: the settings at 1440, 1920 and 360 pixels and the role form at 1440 and 360, light and dark.

**Reviews**

- Architecture, security, database and test reviewers ran to completion: no critical or high finding.
- Fixed: the browser test for a member without the permission could pass before the sidebar had its answer; no browser test asked the new route, or opened the three pages, as a stranger or a visitor; the highlight was not checked in the phone's sheet and on phone width in the settings; the space and heading of the permission groups had no test; an outdated comment, and imprecise sentences in the changelog, a changeset, the handbook and the ADRs.

**Deferred**

- Without JavaScript the sidebar has no link to Activity; its address works.
- The browser's query cache is kept per workspace, not per user. If someone else signs in in another tab, a tab left open can show the first user's links for up to five minutes, or until it loads again. The pages and services check the new user, so only the link is wrong. The same held for the upgrade button before.

## Stage 64: the activity in the order things happened (2027-01-02)

The CI run on `main` after Stage 63 was red: in one browser test "created the role" stood above "deleted the role".

**Cause**

- The audit service listed records by the time it recorded them. It handles several events at once, so two that come shortly after each other could be recorded in either order. This was so before Stage 63.

**What changed**

- Records are listed by the event's own time, newest first, then by event id: in the query, the cursor of the pages, the domain and the index.
- A migration adds the index for the new order, drops the old one, and has the database refuse event times finer than a millisecond. The service does not start without that check.
- The read API is the only place that lists the records. The activity page shows its order unchanged, and no command line reads them.

**Decisions** ([ADR 0063](adr/0063-audit-records-in-the-order-of-the-events.md))

- Events have no sequence number, and their ids are random. Two events of the same millisecond therefore always come in the same order, but not in a meaningful one.
- A page cursor made before the change is refused (400).

**Checks**

- `activity.spec.ts`, unchanged, 25 times in a row: 25 passed.
- Two events a millisecond apart and in the same one, recorded in both orders, against a real PostgreSQL. With the old order put back, these tests fail.
- `pnpm verify`, `pnpm test:integration`, `pnpm web:e2e` (94 tests) and `pnpm copy:drill`: green.

**Reviews**

- Architecture, security, database and test reviewers ran to completion: no critical or high finding.
- Fixed: the start-up check did not cover the new database check; the migration kept readers out longer than needed, and its note for large tables was wrong; the index test checked a copy of the query; the HTTP and consumer tests did not check milliseconds; ADR 0020 still described the old order.

**Deferred**

- An event dated into the future stays on top until then, and one beyond the year 9999 makes the activity page fail. Only a compromised service, or one with a very wrong clock, could send one. A limit needs a decision, because refusing an event loses an audit fact.

## Stage 65: the sidebar follows the viewer (2027-01-02)

The two points deferred in Stage 63.

**What changed**

- The link to Activity is in the sidebar without JavaScript too, for whoever may read the activity. The server asks for the viewer's permissions in the workspace shown and sends them with the page. With JavaScript the link no longer appears a moment late.
- When someone else signs in in another tab, the tabs left open load again. Nothing of the first user's stays: neither links and cached answers, the upgrade button included, nor the name in the header.

**Decisions** ([ADR 0064](adr/0064-the-viewer-in-the-sidebar-and-in-other-tabs.md))

- The proxy names the page's path in a request header, since a layout cannot learn it. It only picks one of the viewer's own workspaces.
- Loading again, rather than the user in the keys of the cache: the layout that knows the user stays in an open tab, so its keys would stay the first user's.

**Checks**

- `pnpm verify`, `pnpm test:integration`, `pnpm web:e2e` (95 tests) and `pnpm copy:drill`: green.
- In the first run of the browser tests the two-factor test failed: it measured the contrast of a dialog while it was fading in. It now waits for that, as `shell.spec.ts` did already.

**Reviews**

- Architecture, security, database and test reviewers ran to completion: no critical or high finding.
- Fixed: permissions that came with the page counted as new again after hours in another workspace; a tab whose own refresh brought another user, or which the browser kept for its back button, did not load again; the waits for Keycloak and the access service added up; the browser test could miss a wrong reload for the same user; older ADRs still described the old way.

**Deferred**

- Nothing new. Signing out alone does not change the other open tabs; their next request is refused.

## Stage 66: reliable tests (2027-01-02)

The provisioning test that failed once, and the small test gaps that earlier stages listed.

**The provisioning test** ("exits with 1 after a failing silo migration", failed once in Stage 33 with the tenant still `provisioning`)

- Run again, as the CLI against real PostgreSQL and RabbitMQ, without one failure:

  | Runs | At once | Extra load                                                             |
  | ---- | ------- | ---------------------------------------------------------------------- |
  | 50   | 2       | none (median 2.7 s, longest 5.7 s)                                     |
  | 100  | 8       | none (median 3.2 s, longest 5.5 s)                                     |
  | 50   | 6       | PostgreSQL held to 0.15 of a CPU (median 10.5 s, longest 13.7 s)       |
  | 90   | 10      | PostgreSQL frozen for 7 s, three or four times in each round of thirty |

- So the cause of that one run is **not proven**: its database error was never recorded. What is certain is the path. The tenant stays `provisioning` only when the undo fails too, or cannot start. A database that did not answer in time during the undo fits that.
- Found on the way, and the reason nobody could tell: in both cases the CLI said "was rolled back". It now says "could not be rolled back", names both errors, and says that the same command finishes it. The exit code stays 1.
- A new test makes the undo fail for certain: a migration turns the silo database into a template, which PostgreSQL refuses to drop. It checks the message, the state, and that running again finishes it.
- The old test is as strict as before. When it fails, it now shows what the CLI wrote.

**What changed**

- Fixed on the way: the notification service took a blank workspace name for an email. It is a 400 now, as tenancy's.
- Tests of two overlapping transactions wait until PostgreSQL says that one blocks the other (`untilBlockedBy` in `@workspace/testing`) instead of a fixed 300 or 500 ms: in the invitation store's and the entitlement store's. In the access store's, other locks in the database no longer count.
- A sign-up's 503 logs the names of both errors and whether the tenant was rolled back.
- Child processes that tooling tests start have a time limit.
- New checks that fail when something is forgotten: a root command without a row in the handbook, and a package that starts a Keycloak without its own step in CI.
- `pnpm copy:drill` compares the version after the bump with the one the changesets lead to.
- Turbo no longer reuses test results when files outside a package that its tests read have changed (`infra/` and `apps/web/messages/`; the tooling's tests read the whole repository and always run).
- New cases: billing without a provider (503, reads still work); `sentry:check` when nothing listens; what a sign-up's 503 logs; the same address with another name (409); the welcome mailer's time limit; the provisioned event's `origin` in audit and in the placements; a subscription that comes before the provisioned event; `createSignupUser`; the broker listener opened and closed 25 times; the language that the new-workspace form sends.
- The browser tests for roles use permissions of the foundation instead of the sample's, and the operator test no longer fails when newer records push its two off the list.
- The component tests cover an unchecked checkbox, the small select, focus, hover, and one toast more than fit on screen.

**Decisions**

- No retry, no longer time limit and no skipped test, as [ADR 0033](adr/0033-test-load-and-time-limits.md) asks. No new ADR.

**Checks**

- `pnpm verify`, `pnpm ui:test` (62 tests), `pnpm web:e2e` (95 tests) and `pnpm copy:drill`: green.
- `pnpm test:integration`: all 14 packages green before the fixes from the reviews; after them, the three packages they touched again: green.

**Reviews**

- Architecture, security, database and test reviewers ran to completion: no critical or high finding.
- Fixed: Turbo did not know that tests read the web app's messages; the entitlement store's lock tests still waited a fixed time; an error text was cut before its secrets were removed; the sign-up's log had lost the kinds of the errors; older ADRs described the undo as certain.

**Deferred**

- The cause of the one failed provisioning run stays unproven. If it comes back, the test shows what the CLI wrote, with both errors.

## Stage 67: the inbox key and a size limit at the broker (2027-01-02)

Two points of the messaging foundation that Stages 7, 10 and 13 deferred.

**What changed**

- The inbox keeps the event type next to the id, in its key. A compromised service can no longer make a consumer skip another service's event by publishing one of its own with the same id. One migration, the same file in every service, the template and the sample.
- RabbitMQ refuses a message over 72 KiB, the consumers' own limit: `infra/rabbitmq/rabbitmq.conf`, used by the local stack and the test containers. A test compares the two numbers.
- The relay parks a row whose message is over the limit. The broker would close the channel, and the row would block its service's outbox for good.
- The audit service dead-letters an event whose id its records already have under another type. Before, it was skipped without a word.

**Decisions** ([ADR 0065](adr/0065-event-type-in-the-inbox-key-and-a-size-limit-at-the-broker.md))

- Rows from before the migration keep an empty type and count as duplicates for every type, so nothing is handled again.
- The consumer's own size check stays, for a broker without the setting.
- The key of the audit records stays as it is.

**Checks**

- `pnpm verify`, `pnpm web:e2e` (95 tests), `pnpm copy:drill` and `pnpm test:integration` (14 packages; messaging again after the fixes from the reviews): green. The new check of `pnpm infra:test` ran against the local stack; the whole suite runs in CI.
- With the check for old rows and the relay's size check broken on purpose, exactly their two tests failed.

**Reviews**

- Architecture, security, database and test reviewers ran to completion: no critical or high finding.
- Fixed: billing was missing from the upgrade order; no test showed that an old row counts for its own consumer only; an empty event type was accepted; nothing compared the services' copies of the messaging migrations; the ADR named only one of the two risks while both versions run.

**Deferred**

- A parked outbox row raises no alert, only an error in the log.
- The dead-letter queues still have no length limit.

## Stage 68: who acted in plan and billing events (2027-01-02)

The audit trail did not say who changed a plan or a subscription, nor which role an invitation offers.

**What changed**

- `entitlement.plan.changed.v1` and `billing.subscription.changed.v1` have an `actor`: a user, an operator or the system. `tenancy.invitation.created.v1` has the offered `role`. All three are optional fields of version 1, because events from before lack them; the code that makes the events requires the actor.
- The audit records of both events are about the user or operator who acted.
- The activity page says who changed the plan, who ended or resumed the subscription, what the payment provider reported, and the role of an invitation, in English, German and Turkish.
- Billing ends and resumes a subscription under the tenant's lock, so the provider's webhook cannot record the user's change first, without the name.

**Decisions** ([ADR 0066](adr/0066-who-acted-in-plan-and-billing-events.md))

- What happens on the provider's pages, a purchase included, is the system's: the provider does not say who was there.
- No actor in the envelope of every event, and no new event versions.

**Checks**

- `pnpm verify`, `pnpm test:integration` (14 packages) and `pnpm web:e2e` (95 tests): green after the fixes from the reviews.
- With the provider call moved out of the lock on purpose, exactly the two tests of that race failed, one in memory and one against PostgreSQL.

**Reviews**

- Architecture, security, database and test reviewers ran to completion: no critical finding. Two high ones, both about tests and both fixed: an outdated expectation in an integration test, and no test that failed without the lock.
- Fixed: a user could be named for another change that the same read found; the subscription to change was read before the lock; the activity page failed as a whole when only the roles could not be read; the time a slow provider can hold the lock was documented too short; missing tests.

**Deferred**

- A slow payment provider can use up billing's database connections when many requests come at once. The risk is from Stage 32; ending and resuming now hold one for up to about 20 seconds.

## Stage 69: membership in every decision, and checks with their write (2027-01-02)

An assigned role worked without a membership, and a permission was checked in one transaction and the change written in the next.

**What changed**

- Who is no current member of a workspace has no permission there, whatever is assigned to them: in every decision, in `/permissions` and in the access service's own operations.
- Creating, editing and deleting a role, and giving and taking one, check and write in one transaction, under one lock per tenant. The membership events take the same lock. A right taken away meanwhile stops the change.
- The permission is also checked once before the lock, so nobody without it waits there.

**Decisions** ([ADR 0067](adr/0067-membership-in-every-decision-and-checks-with-their-write.md))

- One advisory lock per tenant. Not row locks (two managers could block each other), not a version number per person, not serializable transactions.
- A role can still be stored for someone who is no member; it counts once they join.
- Waiting ends after 5 seconds and a holder that hangs is ended after 10, before an event runs out of attempts.

**Checks**

- `pnpm verify`, `pnpm test:integration` and `pnpm web:e2e` (95 tests): green after the fixes from the reviews.
- Each protection was removed on purpose (the membership rule, the lock, the lock of the events, the check before the lock): tests failed every time.

**Reviews**

- Architecture, security, database and test reviewers ran to completion: no critical or high finding.
- Fixed: strangers could queue on a tenant's lock and hold database connections; a holder that hangs could outlast the attempts of an event; two older tests had become trivial; missing tests for the time limit and for a role that waits for its membership.

**Deferred**

- Someone who may manage roles can still send many changes at once, each waiting with a database connection: a task for the rate limits.
- The guard for the last owner counts owner roles without asking whether their holders are members. Only data from before Stage 57 can have such a role.
- Other services check with access first and write in their own database, so a right taken away can allow one more change for up to 30 seconds (ADR 0067).

## Stage 70: only the measuring service records usage (2027-01-02)

Every owner could record usage, and so use up the quota of their own workspace. This closes the known limitation from Stage 12.

**What changed**

- Each monthly meter names the service that measures it. Only that service, with its own identity, may record; users, the operator and other services get 403.
- The permission `entitlement.usage.record` is gone, with its words in English, German and Turkish. Reading needs the same permission as before.

**Decisions** ([ADR 0068](adr/0068-only-the-measuring-service-records-usage.md))

- One recorder per meter, not one identity for all recorders: a service cannot write the meters of another.
- The example meter names `gateway`, a service the foundation does not have. Until a product names its own, nobody can record.

**Checks**

- `pnpm verify`: green after the fixes from the reviews. `pnpm test:integration` and `pnpm web:e2e` (95 tests): green; they started before those fixes, which changed only tests, documents and the place of a comment.
- The check in the use case, the check in the handler and a valid name of the recorder were broken on purpose: tests failed every time.

**Reviews**

- Architecture, security, database and test reviewers ran to completion: no critical or high finding.
- Fixed: the ADR promised a flag on the roles page that does not exist; the upgrade order left out the service that records; no test for an impossible service name in the catalog.
- Not taken: a guard for the whole group of service-only operations. It has one operation, and its use case needs the name of the calling service.

**Deferred**

- A role that names the removed permission still counts it on the roles page until it is saved again. It allows nothing.

## Stage 71: unsubscribe links, and emails that end with the permission (2027-01-02)

Notification emails could only be stopped after signing in, and whoever lost the permission or the role behind it kept getting them.

**What changed**

- Notification emails carry the headers for a one-click unsubscribe (RFC 8058) and a visible link. Invitations, welcome and security emails have neither.
- The link opens a page in English, German or Turkish without a sign-in. A button ends the emails. The link is signed and works for 90 days.
- The notification service listens to the access events, asks the access service who may still read, and ends the subscriptions of the others, with the emails not sent yet.
- New Keycloak client `notifier-service`, and the settings `NOTIFIER_CLIENT_SECRET`, `UNSUBSCRIBE_SECRET` and `WEB_APP_ORIGIN`.

**Decisions** ([ADR 0069](adr/0069-unsubscribe-links-and-emails-that-end-with-the-permission.md))

- A signed token, nothing stored. It can end that one subscription and nothing else.
- The service asks access instead of reading rights from the event, so the order of the events does not matter.
- The access events have a consumer of their own that tries for an hour: while access is down, no other event waits and no lost permission is forgotten.

**Checks**

- `pnpm verify`, `pnpm test:integration`, `pnpm infra:test` and `pnpm web:e2e` (96 tests): green after the fixes from the reviews.
- CI's secret scan took a fictional signing secret in two tests for a key. It has no digits now, and the published commit is listed in `.gitleaksignore`, as the file says.
- Each protection was removed on purpose (signature, expiry, purpose of the token, the question who may read, the service-only operation, the decision): tests failed every time.

**Reviews**

- Architecture, security, database and test reviewers ran to completion. One high finding, fixed: an integration test still expected an email without the link. The database reviewer read the fixes again: nothing critical or high.
- Fixed: about 20 seconds without access sent the event to the dead-letter queue; one transaction per person asked about; a subscription made again meanwhile could be deleted; a test that could not see a wrong membership.
- Accepted and written in the ADR: the question is asked inside the event's transaction, one event at a time.

**Deferred**

- That the DKIM signature covers the two headers needs a real sending domain: unverified.
- `/api/unsubscribe` has no rate limit of its own.
- People who lost the permission before this stage keep the emails until the next access event about them.

## Stage 72: the upgrade button after a purchase, and emails whose text changed (2027-01-02)

**What changed**

- Back from the payment page, the sidebar asks for the upgrade offer every three seconds for up to a minute, until it is gone. Otherwise its answer is kept for five minutes, as before.
- A queued email that Resend refuses because its text changed since the last attempt is sent once more at once, under a key made from the new text.

**Decisions** ([ADR 0070](adr/0070-send-changed-emails-under-a-new-key.md), and a note in [0051](adr/0051-app-frame-with-the-shadcn-sidebar.md))

- The tab remembers in its session storage that it left for the checkout. No new setting, no message from the server.
- Only emails that inform may go out again. An invitation holds a secret link and is given up, as before.

**Checks**

- `pnpm verify`, `pnpm test:integration` and `pnpm web:e2e` (96 tests): green after the fixes from the reviews.
- One of two integration runs failed once in `access` (`membership-consumer.test.ts`): a connection to the test's own RabbitMQ timed out after 10 seconds while several suites started containers. This stage does not touch that code, and the next full run was green.
- Each rule was broken on purpose (who is marked as repeatable, the mark itself, the order of the keys, the key made from the text, asking again only after a checkout, the minute): tests failed every time.
- `pnpm resend:check` has a case for the changed text. It was not run: it needs the key of a real account.

**Reviews**

- Architecture, security, database and test reviewers ran to completion: no critical or high finding.
- Fixed: the check against the real Resend expected the old behaviour; no test said which emails are marked, nor that the offer is not asked for again without a checkout; the longest time of one send was not written down.

**Deferred**

- In another tab, or when the provider's message takes longer than a minute, the button still stays for up to five minutes.
