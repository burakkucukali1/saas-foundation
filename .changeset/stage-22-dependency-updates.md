---
'@workspace/scripts': minor
'@workspace/error-reporting': minor
'@workspace/auth': minor
'@workspace/authz': minor
'@workspace/telemetry': minor
'@workspace/sample-service': minor
---

The 23 minor and patch updates of Dependabot's #25 (Next.js 16.5.3, OpenTelemetry 3.2 / 0.303,
testcontainers 12.2.3, typescript-eslint 8.77 and more), with the two URL checks rewritten for
`prefer-optional-chain`. The service template and the sample take their outside dependencies from
pnpm's default catalog, so a bump no longer drifts. `pnpm sentry:check` sends one test error and
prints only whether Sentry accepted it. Prometheus scrapes the collector's own export counters.
