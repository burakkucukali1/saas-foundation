# @workspace/contracts

Contracts that several services share. The decisions and their reasons are in [ADR 0013](../../docs/adr/0013-access-and-authorization.md) and [ADR 0015](../../docs/adr/0015-tenant-provisioning-saga-and-silo-placement.md).

## Permission catalog (`src/permissions.ts`)

- Every permission any service checks: `<service>.<resource>.<action>`, with what it lets its holder do. A permission outside the catalog grants nothing.
- `pnpm service:new <name>` inserts a block for the new service between `// <name>:begin` and `// <name>:end`, before `// generated-services:end`. Keep the markers. `pnpm project:remove-sample` removes the sample's block.
- Removing a permission is safe: roles that still name it grant nothing for it and are listed as flagged by the access service.
- `LOCALES`: the languages a role has a name in (docs/adr/0060), the same as the web app's.
- `SYSTEM_ROLES`: roles every tenant has, defined in code, with their names in every language. `owner` holds every permission.

## Access service, version 1 (`src/access-v1.ts`)

- The decision API: `decisionPath(tenantId)`, `decisionRequest`, `decisionResponse`.
- The events that invalidate cached decisions: `ACCESS_EVENTS` and their payload schemas.
- `access.membership.applied.v1` `{ subject, requestId }`: the answer to a tenancy membership event, named by its id (docs/adr/0015).

## Access service, version 2 (`src/access-v2.ts`)

- `ACCESS_EVENTS_V2`: `access.assignments.changed.v2` `{ change, subject, role, resource?, changedBy }`, who gave or took which role (docs/adr/0061), and `access.role.changed.v2` `{ roleId, change, before?, after?, changedBy? }`, a role's key (`name`), names and permissions before and after it was created, changed or deleted, for the audit trail (docs/adr/0036). A catalog of its own: the decision caches bind every type of `ACCESS_EVENTS`.

## Who acted, version 1 (`src/actor-v1.ts`)

- `actorSchema`: a user, an operator or the system. `entitlement.plan.changed.v1` and `billing.subscription.changed.v1` carry it as `actor` (docs/adr/0066).

## Tenancy service, version 1 (`src/tenancy-v1.ts`)

- `TENANCY_EVENTS`: `tenancy.member.added.v1` `{ subject, version, systemRole? }`, `tenancy.member.removed.v1` `{ subject, version, removedBy? }` (the version orders one subject's changes), `tenancy.member.confirmed.v1` `{ subject, version }` (a member from before access kept memberships; sent once, docs/adr/0057) and `tenancy.tenant.provisioned.v1` `{ placement }`, with their payload schemas.
- `PLACEMENTS`: `pool` or `silo`. Details in [ADR 0015](../../docs/adr/0015-tenant-provisioning-saga-and-silo-placement.md).

A change that is not backwards compatible is a new version next to `access-v1.ts`, never an edit of it.
