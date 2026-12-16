# 0017. Trace and log every request end to end, by tenant, with dashboards and alerts from files

- Status: Accepted
- Date: 2026-12-16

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
- **Verified by running:** Next.js continues an incoming `traceparent`, and the undici instrumentation carries it to the services. The Next.js docs do not state either.
- **The trace pipeline** (`pipeline.ts`) is shared by services and the web app. Only the services load the module hooks and the http, express, pg and pino instrumentations.
- **Consumers.** The decision-cache listener of `@workspace/authz`, which every service made from the template runs, now processes each access event in a consumer span. The span continues the publisher's trace, so one request shows every service that forgot decisions because of it.
- **What a resource says.** Telemetry carries the service, its instance and its host. The SDK's default process and OS detectors are left out: the process owner is a person's user name on a developer's machine, and the command line helps nobody find a request. `OTEL_NODE_RESOURCE_DETECTORS` hands the choice back to the SDK.

### Tenant in logs and traces

- `registerOperations` (`@workspace/http`) binds the parsed `tenantId` path parameter to the request (`bindRequestTenant`), before the authorization check:
  - every later log line of the request, and its completion line, carries `tenantId`;
  - the active span gets `tenant.id`.
- A refused request is logged under the tenant it asked for; its status shows the refusal. Consumers already logged `tenantId` (docs/adr/0012).
- **Field name.** The field is `tenantId`, as in every other log field (`requestId`, `correlationId`). In Loki it is the structured metadata `tenantId`, so the plan's "query by `tenant_id`" is `{service_name="access"} | tenantId="…"`.
- **Not a metric label:** one series per tenant would not scale (the plan's cardinality risk). Tenants are found in logs and traces only.

### Local services

- `pnpm web:dev|web:start|web:e2e` start the services with the telemetry preload, as their images do. They send to the local collector (`OTEL_*` from `localTelemetryEnv`), at `LOG_LEVEL=info`, so request lines reach Loki.
- The web app sends under the name `web`.
- **The sample service now runs locally too** (`examples/sample`, port `portBase+402`), as the consumer of the access service's events. This reverses the deferral in docs/adr/0016.
  - Its database and broker user are provisioned through the scripts' existing `EXTRA_SERVICES`.
  - Its passwords are in `.env.example`.
  - Both sit in blocks marked `# >>> sample:` … `# <<< sample` in `.env.example` and `infra/compose.yaml`; `pnpm project:remove-sample` deletes the blocks.
  - `local-services.ts` starts the sample only while its folder exists.
- **The traced request deletes a role.** Creating a role changes no decision, so it publishes nothing. Deleting one publishes `access.role.changed.v1`. The web app therefore got role deletion (`DELETE /api/tenants/{slug}/roles/{id}`, Origin check only: no form can send a DELETE, and a cross-site script needs a preflight this app never answers).

### Dashboards and alerts

- **Provisioned from `infra/grafana/provisioning`.** They cannot be saved from the UI.
  - Dashboard "Services overview":
    - requests, 5xx share and 95th-percentile latency per service, from the services' OTLP HTTP metrics;
    - messages per queue and dead letters, from RabbitMQ;
    - logs filtered by a tenant id.
  - Alert rules (folder "Platform"):
    - "Dead letters waiting": any message in a `*.dlq` queue for 5 minutes;
    - "Server errors above 5 %": per service, for 10 minutes.
  - No contact point is provisioned: locally the rules only show their state. A product adds its contact points and notification policy with its hosting.
- **Prometheus scrapes RabbitMQ's per-queue depth** (`/metrics/detailed?family=queue_coarse_metrics`, `rabbitmq_detailed_queue_messages{queue}`), which the dead-letter alert needs.

### Reading Tempo and Loki in tests

- The tests read Tempo and Loki through Grafana's data source proxy, with the local Grafana admin login that `pnpm web:e2e` passes to the test process. No new host ports.
- That login also reaches the web app's process, which never reads it. Accepted for local use only (docs/adr/0005).

## Consequences

- One request can be followed from the click to every consumer, and its log lines found by trace id or by tenant.
- A new service made from the template is traced as a consumer without code of its own. It joins the local stack like the sample: through `pnpm service:new`'s steps, `LOCAL_SERVICES` and a port.
- Existing local setups need `pnpm env:init`, `pnpm infra:up` and `pnpm infra:provision` once, for the sample's database and broker user.
- **Verified by tests:**
  - **End to end** (`pnpm web:e2e`, `apps/web/e2e/observability.spec.ts`):
    - one request with a trace id the test chose gives one trace in Tempo with spans of `web`, `tenancy`, `access` and `sample`. The sample's span is `process access event`. The access span carries `tenant.id`, and the access service's request line is in Loki under that `tenantId` and trace id;
    - a fake JWT sent as `x-request-id`, as a bearer token and in the query is `[REDACTED]` in Loki and absent from Loki and from the trace;
    - Prometheus has the depth of the access service's dead-letter queue.

    Mutations that failed: dropping the undici instrumentation (the trace held only `web`); calling the untraced `applyAccessEvent` in the listener (no `sample`); removing the logger's JWT pattern (the secret reached Loki).

  - **Infrastructure** (`pnpm infra:test`):
    - the dashboard is provisioned and its PromQL is accepted by Prometheus;
    - both alert rules come from the file, and Grafana evaluates each with health `ok`;
    - Prometheus scrapes the per-queue job.
  - **Unit:**
    - tenant binding in `@workspace/http`;
    - the consumer span of `processAccessEvent` (parent from `traceparent`, a new trace without it);
    - the resource detectors (no `process.*` or `os.*` in an exported resource);
    - `remove-sample`'s blocks;
    - the local services' environment;
    - `isSameOrigin` and the client's DELETE.
- **Not decided here:**
  - The broker's `max_message_size` near the consumers' limit (docs/adr/0012) stays open: it needs a RabbitMQ configuration file, which the local stack does not have yet.
  - Contact points, notification policies and alert routing come with hosting.
  - The web app's logs are not sent to Loki: Next.js bundles pino, so the pino instrumentation cannot patch it. Its traces are complete.
