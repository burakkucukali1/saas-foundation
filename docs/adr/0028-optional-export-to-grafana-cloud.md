# 0028. Export telemetry to Grafana Cloud from the collector, only when its credentials are set

- Status: Accepted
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
    - Only some set, or an endpoint that is not an `https` URL without credentials in it: the
      command stops with a message that names the keys, never their values.
  - `pnpm infra:up` prints "Grafana Cloud export on" or "off".
  - The switch is at the collector, so services and the web app change nothing: they still send to
    the local collector only.
- **The token is an external secret.** `env:init` cannot generate it, so ADR 0018's rule "every
  secret-named key of `.env.example` is `__GENERATE__`" gets one exception list,
  `EXTERNAL_SECRETS` (`GRAFANA_CLOUD_API_TOKEN`), whose entries must be empty there.
  `check:secret-sources` also checks the new Compose file. The secret still lives only in the
  person's `.env`.
- **Not in CI.** The workflows use no GitHub secret but `GITHUB_TOKEN` (ADR 0018), and CI's
  telemetry is test traffic. Exporting from CI would need that rule changed first.
- **Recommended, not done:** Grafana's own collector, Alloy, or exporting from the services
  directly. Either would change what runs locally.

## Consequences

- What leaves the machine once it is on: everything the local stack receives. That is spans with
  `tenant.id` and route names, log lines (already redacted, ADR 0006) with `tenantId` and
  `requestId`, and the services' metrics, every 15 s. Turning it on is the person's decision about a
  third party. Prometheus's scrapes of RabbitMQ, Keycloak, Tempo and Loki stay local: they do not
  pass the collector.
- If Grafana Cloud is unreachable or refuses the token, the collector retries and logs "Exporting
  failed" for `otlphttp/grafana_cloud`. The local exporters are not held up.
- A token change needs `pnpm infra:up` again (the collector reads the variables at start).
- Grafana Cloud's free tier has limits on series, log volume and traces. Local development traffic
  is small; heavy e2e runs with the export on use up quota.
- Not verified: the access policy scopes the token needs (Grafana's pages do not name them here).
  Also not verified: any export to a real Grafana Cloud stack. Only a fake gateway (a collector with
  `basic_auth` on its receiver) was used.

## Verification

- `packages/telemetry/test-integration/grafana-cloud-export.test.ts` (Testcontainers, the pinned
  collector image, config files and command):
  - the exporting collector delivers a span, a log record and a gauge to a fake gateway that
    requires the fictional Basic credentials;
  - Tempo, Loki and Prometheus stand-ins (at the names `config.yaml` uses) still receive all three;
  - with a wrong token the gateway refuses (401) and the local ends still receive.
  - Removing the local exporter from the second file makes both tests fail (checked).
- Unit tests (`tooling/scripts/test/grafana-cloud.test.ts`): the switch (off, on, partial, bad
  endpoint, no values in errors), the Compose file only when on, the overlay's variables and
  mount, each pipeline keeping the local exporters, `config.yaml` free of Grafana Cloud settings,
  and the empty external secret.
- On this machine, with fictional values and an unresolvable `.test` endpoint in the shell:
  - `pnpm infra:up` printed "Grafana Cloud export on";
  - the collector logged retries for the cloud exporter;
  - `pnpm infra:test`'s observability tests passed, among them the log record reaching Loki;
  - `pnpm web:e2e` passed its observability tests (see the stage log).
