---
'@workspace/access-service': minor
'@workspace/auth': minor
'@workspace/contracts': minor
'@workspace/notification-service': patch
'@workspace/tenancy-service': minor
'@workspace/testing': minor
'@workspace/ui': minor
'@workspace/web': minor
---

Members with names, addresses, join date and role badges, and invitations with a role from a dialog
(docs/adr/0052). `tenancy.member.added.v1` has a new optional field, `grant`, which older consumers
refuse: update access, entitlement, audit and notification first, then tenancy, then the web app. The
tenancy service has a new optional setting, `DIRECTORY_CLIENT_SECRET`: the secret of the new Keycloak
client `directory-service`, which may only view users. Without it members are listed by ID. The permission
`tenancy.members.read` now shows names and email addresses too, also through existing roles. Local
realms get the client from `pnpm env:init` and `pnpm infra:up`.
