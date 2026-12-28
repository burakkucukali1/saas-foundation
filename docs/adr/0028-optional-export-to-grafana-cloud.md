# 0028. Export telemetry to Grafana Cloud from the collector, only when its credentials are set

- Status: Accepted
- Amended by: docs/adr/0029 (token scopes, the collector's export counters, the real export)
- Date: 2026-12-28

## Context

Telemetry goes from the services and the web app over OTLP to the local OpenTelemetry Collector,
which sends traces to Tempo, logs to Loki and metrics to Prometheus (ADR 0017). The task asked for:

- an optional configuration that exports traces, logs and metrics from that collector to Grafana
  Cloud over OTLP, on only when the credentials are in the environment;
- the local Grafana, Tempo, Loki and Prometheus unchanged;
- the variables in `.env.example` with placeholders, and a section in the running-and-checking
  handbook. The person creates the Grafana Cloud stack and sets the values.

What the documentation says (checked 2026-12-28):

- Grafana Cloud's OTLP gateway is one endpoint, `https://otlp-gateway-<region>.grafana.net/otlp`
  ("use the OTLP endpoint from your stack's OpenTelemetry tile", since the host can differ), with
  Basic authentication: the stack's instance ID as user name and a token as password. Its example
  for an upstream collector uses `otlphttp` with the `basicauth` extension for all three signals
  ([send data over OTLP](https://grafana.com/docs/grafana-cloud/send-data/otlp/send-data-otlp/),
  [OpenTelemetry Collector](https://grafana.com/docs/grafana-cloud/monitor-applications/application-observability/collector/opentelemetry-collector/)).
- The collector takes several `--config` files and merges them; each may be partial and refer to
  components of the others ([configuration](https://opentelemetry.io/docs/collector/configuration/)).
  The page does not say whether a list (a pipeline's `exporters`) is replaced or appended.
- The basic authentication extension's component type is now `basic_auth`; `basicauth` is a
  deprecated alias
  ([README](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/extension/basicauthextension)).

## Decision

- **A second collector file, added only when it is on.**
  - `infra/otel-collector/grafana-cloud.yaml` adds a `basic_auth/grafana_cloud` extension and an
    `otlphttp/grafana_cloud` exporter, and names it in the traces, logs and metrics pipelines next
    to the local exporter.
  - `infra/compose.grafana-cloud.yaml` gives the collector that file as its second `--config`,
    mounts it read-only, and passes the three variables, to that container only.
  - `config.yaml` and `compose.yaml` are not changed at all.
- **Lists replace, so the local exporters are named again.** Checked with the pinned image
  (0.167.0): a pipeline's `exporters` in the second file replaces the first file's list. Without the
  local exporter in it, Tempo receives nothing (the integration test fails that way). A unit test
  keeps each pipeline of the second file equal to the first file's exporters plus Grafana Cloud.
- **On only with all three keys.** `GRAFANA_CLOUD_OTLP_ENDPOINT`, `GRAFANA_CLOUD_INSTANCE_ID` and
  `GRAFANA_CLOUD_API_TOKEN`, from `.env` or the shell (the shell wins, as in Compose).
  - `pnpm infra:*` adds the Compose file when all three have a value. All empty: the stack is
    exactly what it was before this stage.
    - The export also stays off in these cases, and `pnpm infra:up` stops with a message that
      names the keys, never their values:
      - only some keys are set;
      - a value has spaces around it (Compose would pass it on unchanged);
      - the endpoint is not an `https` URL without credentials in it;
      - `CI=true`.
    - Commands that do not start the collector run on without the export: `infra:down`, `reset`,
      `logs`, `provision`, and the web and provisioning scripts. A half-edited `.env` never
      keeps anyone from stopping the stack.
  - `pnpm infra:up` prints "Grafana Cloud export on" or "off".
  - The switch is at the collector, so services and the web app change nothing: they still send to
    the local collector only.
- **The token is an external secret.** `env:init` cannot generate it, so ADR 0018's rule "every
  secret-named key of `.env.example` is `__GENERATE__`" gets one exception list,
  `EXTERNAL_SECRETS` (`GRAFANA_CLOUD_API_TOKEN`), whose entries must be empty there.
  The secret still lives only in the person's `.env`.
- **`check:secret-sources` covers the new files.**
  - It reads every `infra/compose*.yaml`.
  - New: in every `infra/otel-collector/*.yaml`, a secret-named setting (`password`, `token`, `…_key`) must be `${env:NAME}`.
- **Not in CI.** The workflows use no GitHub secret but `GITHUB_TOKEN` (ADR 0018), and CI's
  telemetry is test traffic. With `CI=true`, `infra:up` refuses to start when a workflow sets the keys, for
  example from repository variables. Exporting from CI would need both rules changed first.
- **Recommended, not done:** Grafana's own collector, Alloy, or exporting from the services
  directly. Either would change what runs locally.

## Consequences

- What leaves the machine once it is on: everything the local collector receives.
  - Spans with route names and the requested `tenant.id`. It is set from the path before the
    permission check, so it can name a tenant the caller was refused.
  - SQL statement text without parameter values, and database and role names. Silo database names
    contain the tenant id.
  - Log lines, already redacted (ADR 0006), with `tenantId` and `requestId`.
  - Error messages, redacted by pattern only. PostgreSQL's can repeat input values.
  - The services' metrics, every 15 s with `web:dev`.

  The SDKs redact; the collector forwards what it gets. Any process on this machine can send to the
  collector's 127.0.0.1 ports, and that goes out under the token too. Turning the export on is the
  person's decision about a third party. Prometheus's scrapes of RabbitMQ, Keycloak, Tempo and Loki
  stay local: they do not pass the collector.

- Unlike Sentry in ADR 0027, `web:e2e` and `infra:test` traffic, fictional data, reaches the stack
  when the export is on. That is accepted: it is the person's own stack and choice, and it shows the
  export working. Turn the export off before long test runs to save quota.
- The token is visible to anyone on this machine who can run `docker inspect`, as every `.env`
  secret of the stack is. Give it only the write rights it needs and an expiry, if the portal
  offers one.
- If Grafana Cloud is unreachable, the collector retries and logs "Exporting failed" for
  `otlphttp/grafana_cloud`. If it refuses the token, the collector logs the 401 and drops the batch.
  Either way the local exporters are not held up (both tested).
- A token change needs `pnpm infra:up` again (the collector reads the variables at start).
- Grafana Cloud's free tier has limits on series, log volume and traces. Local development traffic
  is small; heavy e2e runs with the export on use up quota.
- Token scopes (amended by ADR 0029, checked 2026-12-28): the access policy page lists
  `metrics:write`, `logs:write` and `traces:write` ("Write metrics/logs/traces to a Grafana Cloud
  stack"), and the export sends all three signals, so the token needs those three and nothing else.
  The OTLP page names no scope; it creates the token from the stack's OpenTelemetry tile. Not
  verified: which scopes that tile gives a token by default.
- Export to a real Grafana Cloud stack (ADR 0029, 2026-12-28): after `infra:reset`, `infra:up` and the
  local test suites, the collector's own counters showed `otlphttp/grafana_cloud` sending as many
  spans, log records and metric points as the local exporters, with no failed sends and no export
  error in its log.
- Seen in the stack's Explore (by the user, 2026-12-28, with a token the user created with write rights only; its scopes were not read back):
  - traces of `tenancy` and `web` (Tempo);
  - `http_server_request_duration_seconds_count` series of `tenancy`, and series of
    `notification` (Prometheus);
  - logs of `notification` (Loki).

  Nothing else was looked at. The token's scopes are taken from Grafana's documentation above,
  not read from the token. The query `{service_name="notification"} |= "email dispatch round"`
  returned no data in that window, so the handbook checks with `{service_name="notification"}`.

## Verification

- `packages/telemetry/test-integration/grafana-cloud-export.test.ts` (Testcontainers, the pinned
  collector image, config files and command):
  - the exporting collector delivers a span, a log record and a gauge to a fake gateway that
    requires the fictional Basic credentials;
  - Tempo, Loki and Prometheus stand-ins (at the names `config.yaml` uses) still receive all three;
  - with a wrong token the exporter logs the gateway's 401, nothing arrives there, and the local
    ends still receive;
  - with an unreachable gateway the collector keeps accepting, and the local ends receive every
    round.
  - Each end is matched by the probe's service name per signal, and each test has its own network
    and containers.
  - Removing the local exporter from the second file makes all three fail (checked).
- `tooling/scripts/test-integration/infra.test.ts`, run by `pnpm infra:test`, compares
  `docker compose config` with and without the overlay.
  - Only the collector differs.
  - Both configuration files are mounted read-only, the command is compose.yaml's plus the second
    `--config`, and the environment gains the three keys.
  - Pointing the overlay's mount target at `config.yaml` makes it fail (checked); the mount's source is checked too.
- Unit tests (`tooling/scripts/test/grafana-cloud.test.ts`, `secret-sources.test.ts`):
  - the switch: off, on, partial, padded, a bad endpoint, CI, and no values in its problems;
  - `composeContext` from a temporary `.env`: the shell wins, and a half-set export does not
    throw;
  - the Compose file is added only when the export is on;
  - the overlay keeps compose.yaml's command, and its variables and mount;
  - each pipeline changes its exporters only, and the extensions are kept;
  - `config.yaml` has no Grafana Cloud settings;
  - the empty external secret and the collector-secret rule.
- On this machine, with fictional values and an unresolvable `.test` endpoint in the shell:
  - `pnpm infra:up` printed "Grafana Cloud export on";
  - the collector logged retries for the cloud exporter;
  - `pnpm infra:test`'s observability tests passed, among them the log record reaching Loki;
  - `pnpm web:e2e` passed its observability tests (see the stage log).
