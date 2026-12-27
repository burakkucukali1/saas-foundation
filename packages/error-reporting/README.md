# @workspace/error-reporting

Error reporting to Sentry (docs/adr/0027) for the services, the web app's server and its browser pages. Off without `SENTRY_DSN`: nothing is started and nothing is sent.

- `readErrorReportingConfig(env)`: `SENTRY_DSN`, `SENTRY_ENVIRONMENT` (default `local`), `SENTRY_RELEASE`; undefined without a DSN, an error naming the variable for a malformed value. `ingestOrigin(config)`: the origin for the Content-Security-Policy.
- Inside: every event is rebuilt from an allowlist before it is sent (`src/scrub.ts`), its texts redacted with `@workspace/logger/redact` and the input values PostgreSQL puts in error messages blanked. The only tags are `service`, `tenant_id` and `request_id`.
- `./node`: `startErrorReporting(service, env, { unhandledRejections })` (the telemetry preload of every service with `crash`, the web telemetry with `keep`), `reportError(error, { tenantId, requestId })` (the error handler of `@workspace/http` calls it for 5xx), `flushErrorReporting()` (the telemetry shutdowns call it). Apps reach it only through `@workspace/telemetry/web` (check:deps).
- `./browser`: `startBrowserErrorReporting(config, service)`, started by the web app's layout only when a DSN is set.

Errors only: no Sentry tracing (OpenTelemetry stays the app's own), no breadcrumbs, no default integrations, every kind of data collection off.
