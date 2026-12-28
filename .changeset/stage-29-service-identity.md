---
'@workspace/auth': minor
'@workspace/testing': minor
'@workspace/scripts': minor
'@workspace/access-service': minor
'@workspace/tenancy-service': minor
---

Services call each other with their own identity (docs/adr/0034). `@workspace/auth` gets
`clientCredentialsTokens`, `callingService` and `requireCallingService`. Access's removal
reservation (`POST /v1/tenants/{id}/removals`) takes only tenancy's service token. Tenancy needs
`SERVICE_CLIENT_SECRET`. The realm gets the `tenancy-service` client, and `pnpm infra:up` applies it
to an existing realm.
