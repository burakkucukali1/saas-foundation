---
'@workspace/error-reporting': minor
'@workspace/http': minor
'@workspace/telemetry': minor
'@workspace/web': minor
'@workspace/scripts': minor
---

Error reporting to Sentry for the services, the web server and the browser, configured by
`SENTRY_DSN`, `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE` and off without a DSN. Events are rebuilt
from an allowlist and redacted with the logger's rules; only the service, the tenant id and the
request id are attached. The CSP's `connect-src` gains Sentry's origin when a DSN is set, and
`pnpm web:e2e` reports to a fake Sentry on this machine.
