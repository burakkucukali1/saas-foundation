# 0017. Trace and log every request end to end, by tenant, with dashboards and alerts from files

- Status: Accepted
- Date: 2026-12-16
- Amended by: docs/adr/0027 (the telemetry preload and the web telemetry also start error reporting to Sentry, off without SENTRY_DSN, and flush it on shutdown; `@workspace/telemetry/web` re-exports `reportError`, the web server's only way to it)
- Amended by: docs/adr/0028 (the collector also exports to Grafana Cloud when the three `GRAFANA_CLOUD_*` keys are set; the local pipelines are unchanged)
- Amended by: docs/adr/0036 (creating a role now publishes `access.role.changed.v2`, for the audit trail; the traced deletion still publishes `access.role.changed.v1`)
- Amended by: docs/adr/0032 (every service and the web app carry `service.namespace=<project name>`, so Prometheus's `job` is `<name>/<service>`; the Grafana folder is the project's display name)

## Context

Stage 10 makes the observability stack of docs/adr/0005 useful. A request must be followable from the web app through the services and the broker to every consumer. Logs must be findable by tenant without giving up redaction. Dashboards and alert rules must come from the repository, not from clicks.

Before this stage:

- the services traced themselves (`@workspace/telemetry`), and events carried their trace through the outbox and the broker (docs/adr/0012);
- the web app was not traced;
- logs had no tenant;
- the services started by `pnpm web:dev|web:e2e` ran without telemetry;
- the dead-letter queues had no alert (deferred in docs/adr/0012).

## Decision

### Traces

- **Web app.** `src/instrumentation.ts` starts `@workspace/telemetry/web` in the Node.js runtime.
  - Next.js makes its own spans for requests, rendering and `fetch`.
  - The undici instrumentation puts `traceparent` on the backend-for-frontend's calls to the services.
  - Spans get the same redaction as the services' spans (redaction first, then OTLP).
  - `@workspace/telemetry` is a server external package: Node.js loads it at run time instead of the bundler.
  - Spans still in the batch are flushed when the server gets SIGTERM.
- **The web app is the edge: it ignores trace context from the browser.** Its propagator injects `traceparent` into calls to the services but does not continue an incoming one. Otherwise a browser could join its requests to another trace, or mark them as not sampled. `WEB_TRUST_INCOMING_TRACE=true` turns continuation on; only `pnpm web:e2e` sets it, so the tests can send a trace id they chose.
- **Propagation and sampling, everywhere.**
  - Only W3C trace context is propagated. The SDK's default also carries W3C baggage, which would pass any caller's values into every service.
  - Every trace is recorded, whatever the caller's sampled flag says.
  - `OTEL_PROPAGATORS` and `OTEL_TRACES_SAMPLER` hand either choice back to the SDK.
- **Span names keep no URL and no query string.**
  - Next.js names its fetch spans `fetch <METHOD> <url>`, with the services' raw paths, ids included. Span names are also a label of Tempo's span metrics, so each tenant and role would have made a series of its own.
  - A URL in a span name keeps its origin (and the route template, when the span has one); a query string is dropped. `next.span_name` is treated the same way.
- **Verified by running:** Next.js continues an incoming `traceparent`, and the undici instrumentation carries it to the services. The Next.js docs do not state either.
- **The trace pipeline** (`pipeline.ts`) is shared by services and the web app. Only the services load the module hooks and the http, express, pg and pino instrumentations.
- **Consumers.** The decision-cache listener of `@workspace/authz`, which every service made from the template runs, now processes each access event in a consumer span. The span continues the publisher's trace, so one request shows every service that forgot decisions because of it.
- **What a resource says.** Telemetry carries the service and its instance.
  - The SDK's default host, process and OS detectors are left out. The host name is a person's machine name on a developer's machine, and so is the process owner. The command line helps nobody find a request.
  - A deployment that wants the host sets it in `OTEL_RESOURCE_ATTRIBUTES`. `OTEL_NODE_RESOURCE_DETECTORS` hands the choice back to the SDK.

### Tenant in logs and traces

- `registerOperations` (`@workspace/http`) binds the parsed `tenantId` path parameter to the request (`bindRequestTenant`), before the authorization check:
  - every later log line of the request, and its completion line, carries `tenantId`;
  - the active span gets `tenant.id`.
- A refused request is logged under the tenant it asked for; its status shows the refusal. Consumers already logged `tenantId` (docs/adr/0012).
- **The bound tenant is not authorized.** It is the client's path value, so it stays inside `@workspace/http`: the public `RequestContext` has no tenant field. Handlers take their tenant from the authorization guard, never from the request context.
- The tenant path parameter is named once, `TENANT_PARAM` in `@workspace/http`; `@workspace/authz` re-exports it.
- **The tenancy service** has no `tenantId` in its paths. It binds the tenant it resolved for a member (`GET /tenants/{slug}`), so its request lines are found by tenant too.
- **Consumer spans** carry `tenant.id` of an applied event, and fail (status ERROR) when applying it throws.
- **Field name.** The field is `tenantId`, as in every other log field (`requestId`, `correlationId`). In Loki it is the structured metadata `tenantId`, so the plan's "query by `tenant_id`" is `{service_name="access"} | tenantId="…"`.
- **Not a metric label:** one series per tenant would not scale (the plan's cardinality risk). Tenants are found in logs and traces only.

### Local services

- `pnpm web:dev|web:start|web:e2e` start the services with the telemetry preload, as their images do. They send to the local collector (`OTEL_*` from `localTelemetryEnv`), at `LOG_LEVEL=info`, so request lines reach Loki.
- The web app sends under the name `web`.
- **The sample service now runs locally too** (`examples/sample`, port `portBase+402`), as the consumer of the access service's events. This reverses the deferral in docs/adr/0016.
  - Its database and broker user are provisioned through the scripts' existing `EXTRA_SERVICES`.
  - Its passwords are in `.env.example`.
  - Everything about the sample outside `examples/` sits in blocks marked `>>> sample:` … `<<< sample` in a `#` or `//` comment, and `pnpm project:remove-sample` deletes them:
    - its passwords and provisioning in `.env.example` and `infra/compose.yaml`;
    - its port in `ports.ts` and its entry in `LOCAL_SERVICES`;
    - its name as the consumer the observability test expects.
  - A unit test checks that these files mention the sample only inside blocks, and `pnpm copy:drill` checks that nothing of it is left after removal.
- **Only the migration step gets the migrator's connection string.** The running service gets the app role only (least privilege). The local processes still inherit the developer's shell environment: an `OTEL_PROPAGATORS` or `OTEL_TRACES_SAMPLER` set there replaces the defaults above, as intended for those variables.
- **Locally, metrics are exported every 15 seconds,** as often as Prometheus scrapes, so dashboards and rates fill within a minute.
- **The traced request deletes a role.** Creating a role changes no decision, so it publishes nothing. Deleting one publishes `access.role.changed.v1`. The web app therefore got role deletion (`DELETE /api/tenants/{slug}/roles/{id}`, Origin check only: no form can send a DELETE, and a cross-site script needs a preflight this app never answers).

### Dashboards and alerts

- **Provisioned from `infra/grafana/provisioning`.** They cannot be saved from the UI.
  - Dashboard "Services overview":
    - requests, 5xx share and 95th-percentile latency per service, from the services' OTLP HTTP metrics;
    - messages per queue and dead letters, from RabbitMQ;
    - logs filtered by a tenant id.
  - Alert rules (folder "Platform"):
    - "Dead letters waiting": any message in a `*.dlq` queue for 5 minutes, one alert per queue;
    - "Server errors above 5 %": per service, for 10 minutes. A service without errors has the value 0, not "no data".
  - The log panel's tenant filter is a LogQL raw string (backticks), so a typed value cannot end the string.
  - No contact point is provisioned: locally the rules only show their state. A product adds its contact points and notification policy with its hosting.
- **Prometheus scrapes RabbitMQ's per-queue depth** (`/metrics/detailed?family=queue_coarse_metrics`, `rabbitmq_detailed_queue_messages{queue}`), which the dead-letter alert needs. It drops the decision-cache queues: every service instance declares its own, with a random name and anew on each reconnect, so they would make a new series each time.

### Loki's disk guard in CI

- Loki 3.7 refuses every write once the disk under its write-ahead log is more than 90 % full (`-ingester.wal-disk-full-threshold`, default 0.9). It answers `503 Ingester is shutting down` while it keeps answering queries, so logs never arrive and tests only time out.
- The guard stays as it is: it protects every copied product.
- **CI frees disk instead.** Before `pnpm infra:up`, the "Local infrastructure" job removes preinstalled toolchains it never uses (.NET, Android SDK, GHC, CodeQL). It installs Chromium before `pnpm infra:test`, so the Loki check runs with the disk as full as during the end-to-end tests. It prints the disk usage before and after the clean-up, before the tests, and on failure.
- On failure the job also prints every line of Loki, Tempo and the collector (`pnpm infra:logs --full <service ...>`).
- `pnpm infra:test` sends a log record through the collector and reads it back from Loki. A Loki that refuses writes fails there, with the cause in the collector's log.

### Reading Tempo and Loki in tests

- The tests read Tempo and Loki through Grafana's data source proxy, with the local Grafana admin login that `pnpm web:e2e` passes to the test process. No new host ports.
- That login and the test user's password do not reach the web app's process: Playwright's `webServer.env` blanks them. Playwright 1.66 puts `webServer.env` over the inherited environment, which was checked in its source. A viewer-only service account would be narrower than the admin login; it is left for when Grafana runs outside a developer's machine.

## Consequences

- One request can be followed from the click to every consumer, and its log lines found by trace id or by tenant.
- A new service made from the template is traced as a consumer without code of its own. It joins the local stack like the sample: through `pnpm service:new`'s steps, `LOCAL_SERVICES` and a port.
- Existing local setups need `pnpm env:init`, `pnpm infra:up` and `pnpm infra:provision` once, for the sample's database and broker user.
- **Verified by tests:**
  - **End to end** (`pnpm web:e2e`, `apps/web/e2e/observability.spec.ts`; each test may take three minutes, each poll one):
    - one request with a trace id the test chose gives one trace in Tempo with spans of `web`, `tenancy`, `access` and `sample`.
      - The sample's own spans include `process access event`.
      - The trace carries one `tenant.id`.
      - No span name contains the role's or the tenant's id.
      - The request lines of tenancy and access are in Loki under that `tenantId` and trace id;
    - a fake JWT sent as `x-request-id`, as a bearer token and in the query is `[REDACTED]` in Loki and absent from Loki and from the trace;
    - a fictional OAuth `code`, `state` and token sent in query strings to the web app are absent from its spans;
    - Prometheus has `http_server_request_duration_seconds` for the access service under `job="access"` (since docs/adr/0032 `job="<project name>/access"`), and the 5xx rule's query returns a series for it;
    - Prometheus has the depth of the access service's dead-letter queue.
    - `tenants.spec.ts`: a role of North cannot be deleted through South's URL, and a role id that is not a UUID is not found.

    Mutations that failed:
    - dropping the undici instrumentation: the trace held only `web`;
    - calling the untraced `applyAccessEvent` in the listener: no `sample`;
    - removing the logger's JWT pattern: the secret reached Loki;
    - leaving span names to the plain redaction: the role id was in a Next.js fetch span name.

  - **Infrastructure** (`pnpm infra:test`):
    - the dashboard is provisioned, its PromQL is accepted by Prometheus and its LogQL by Loki;
    - both alert rules come from the file, and Grafana evaluates each with health `ok`;
    - Prometheus scrapes the per-queue job;
    - a message in a fictional `*.dlq` queue shows up in the dead-letter rule's own query, under its queue.
  - **Unit:**
    - tenant binding in `@workspace/http`: on the log lines, also of a request the guard refused, and on the active span;
    - the consumer span of `processAccessEvent`: parent from `traceparent`, a new trace without it, `tenant.id`, an ignored event, a failure;
    - the resource detectors: no `host.*`, `process.*` or `os.*` in an exported span, log or metric resource;
    - the stable metric name `http.server.request.duration`;
    - propagation: no baggage; a caller's "not sampled" is recorded; the web app ignores `traceparent` unless trusted;
    - span names without URLs or query strings;
    - `remove-sample`'s blocks;
    - the local services' environment;
    - `isSameOrigin` and the client's DELETE.
- **Not decided here:**
  - The broker's `max_message_size` near the consumers' limit (docs/adr/0012) stays open: it needs a RabbitMQ configuration file, which the local stack does not have yet. **Done** in docs/adr/0065.
  - Contact points, notification policies and alert routing come with hosting.
  - The web app's logs are not sent to Loki: Next.js bundles pino, so the pino instrumentation cannot patch it. Its traces are complete.
  - Which span gets `tenant.id` in a service: the span active in the route handler, made by the Express instrumentation. Whether it is the HTTP server span is unverified; the tests check that the trace carries the tenant.
  - The test takes the tenant id from the trace, not from an independent source: the web app's API does not expose tenant ids.
