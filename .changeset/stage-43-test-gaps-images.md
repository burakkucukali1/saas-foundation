---
'@workspace/ui': patch
'@workspace/web-core': patch
'@workspace/web': patch
'@workspace/access-service': patch
'@workspace/audit-service': patch
'@workspace/billing-service': patch
'@workspace/entitlement-service': patch
'@workspace/notification-service': patch
'@workspace/tenancy-service': patch
'@workspace/scripts': patch
---

The error pages retry with Next.js's `retry`, which fetches the page again, instead of `reset`
(docs/adr/0047). The service images are built on `node:26.15.1-alpine` and bring their Alpine
packages up to date (`apk upgrade` in the final `runtime` stage, which `pnpm images:scan` builds
without the cache and `pnpm check:workflows` requires), which fixes busybox's CVE-2026-124747. `pnpm ui:test` checks
an open menu with both themes, and every frame's error boundary has a test.
