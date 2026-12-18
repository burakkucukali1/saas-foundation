---
'@workspace/audit-service': minor
'@workspace/contracts': minor
'@workspace/db': minor
'@workspace/web': minor
---

Audit records: every foundation event recorded once per tenant in an append-only table, checked at
start-up and in readiness, a cursor-paged read API, and an Activity panel on the tenant page.
`@workspace/db` exports `databaseUnavailable`.
