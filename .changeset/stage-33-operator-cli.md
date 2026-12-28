---
'@workspace/contracts': minor
'@workspace/tenancy-service': minor
'@workspace/entitlement-service': minor
'@workspace/audit-service': minor
'@workspace/web': minor
'@workspace/scripts': minor
'@workspace/testing': minor
'@workspace/auth': minor
'@workspace/db': minor
---

Operator actions in `pnpm cli` (docs/adr/0038): `tenants list`, `tenant show`, `members list`,
`plan show` and `plan change`, next to `tenant create`. The CLI acts as the Keycloak client
`operator-service` (client credentials, secret `OPERATOR_CLIENT_SECRET`) on operator-only endpoints
of the tenancy and entitlement services, which answer 403 to every other token. Each action is
recorded in the touched tenant's audit trail as `tenancy.operator.acted.v1` or
`entitlement.operator.acted.v1`, which the audit service records and the activity panel labels
"Operator action". Tenancy gets the policy `tenants_operator_lookup`. `@workspace/auth` exports
`callingServiceGuard`, `@workspace/db` exports `setTransactionTenant`; `service:new` refuses the
name `operator`. The e2e tests change plans
through the CLI; `e2e-operator.ts` is gone. Run `pnpm env:init` and `pnpm infra:up` after pulling.
