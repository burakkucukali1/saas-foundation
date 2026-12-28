---
'@workspace/contracts': minor
'@workspace/tenancy-service': minor
'@workspace/entitlement-service': minor
'@workspace/notification-service': minor
'@workspace/web': minor
'@workspace/scripts': minor
---

Self-service tenants (docs/adr/0039). A signed-in user with a verified address who belongs to no
tenant makes one on the home page: `POST /api/tenants` forwards to the tenancy service's new
`POST /tenants`, which runs the provisioning saga with the user as owner and a pool placement, under
a lock of the user, and answers 201 once the tenant is active. The saga stores its origin, and
`tenancy.tenant.provisioned.v1` carries it as an optional `origin` field. The entitlement service's
new consumer `tenancy-tenant-plans` starts a `self-service` tenant on `SELF_SERVICE_PLAN` (`solo`). The
notification service's new service operation `POST /tenants/{id}/welcome-emails` sends the welcome
email for tenancy's own token. Tenancy gets the migration `1767300000000_create-self-service.sql`
(the saga's origin, and the policy `provisioning_sagas_of_owner`) and the setting
`OWNER_CONFIRMATION_TIMEOUT_MS`. A tenant makes at most `INVITATIONS_PER_DAY` (a new tenancy setting,
20 by default) invitations in 24 hours, withdrawn ones included (409 after that). `pnpm web:e2e` makes a new fictional user for each run.
