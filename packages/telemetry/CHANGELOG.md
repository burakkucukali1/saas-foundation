# @workspace/telemetry

## 1.0.0

### Minor Changes

- a33692f: Error reporting to Sentry for the services, the web server and the browser, configured by
  `SENTRY_DSN`, `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE` and off without a DSN. Events are rebuilt
  from an allowlist and redacted with the logger's rules; only the service, the tenant id and the
  request id are attached. The CSP's `connect-src` gains Sentry's origin when a DSN is set, and
  `pnpm web:e2e` reports to a fake Sentry on this machine.
- bb22798: An optional export of traces, logs and metrics from the local OpenTelemetry Collector to Grafana
  Cloud over OTLP, on only when `GRAFANA_CLOUD_OTLP_ENDPOINT`, `GRAFANA_CLOUD_INSTANCE_ID` and
  `GRAFANA_CLOUD_API_TOKEN` are set; the local Tempo, Loki, Prometheus and Grafana are unchanged.
  `pnpm infra:*` adds the export's Compose file only then and stops on a partial setting.
  `@workspace/testing` exports `readComposeService`, `findRepositoryRoot` and `pinRyukImage`, and the
  telemetry package gains an integration test of the export against the pinned collector image.
- 797a66d: The 23 minor and patch updates of Dependabot's #25 (Next.js 16.5.3, OpenTelemetry 3.2 / 0.303,
  testcontainers 12.2.3, typescript-eslint 8.77 and more), with the two URL checks rewritten for
  `prefer-optional-chain`. The service template and the sample take their outside dependencies from
  pnpm's default catalog, so a bump no longer drifts. `pnpm sentry:check` sends one test error and
  prints only whether Sentry accepted it. Prometheus scrapes the collector's own export counters.

### Patch Changes

- Updated dependencies [a33692f]
- Updated dependencies [797a66d]
  - @workspace/error-reporting@1.0.0
  - @workspace/logger@1.0.0
