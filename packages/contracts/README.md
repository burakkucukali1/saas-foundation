# @workspace/contracts

Contracts that several services share. The decision and its reasons are in [ADR 0013](../../docs/adr/0013-access-and-authorization.md).

## Permission catalog (`src/permissions.ts`)

- Every permission any service checks: `<service>.<resource>.<action>`, with what it lets its holder do. A permission outside the catalog grants nothing.
- `pnpm service:new <name>` inserts a block for the new service between `// <name>:begin` and `// <name>:end`, before `// generated-services:end`. Keep the markers. `pnpm project:remove-sample` removes the sample's block.
- Removing a permission is safe: roles that still name it grant nothing for it and are listed as flagged by the access service.
- `SYSTEM_ROLES`: roles every tenant has, defined in code. `owner` holds every permission.

## Access service, version 1 (`src/access-v1.ts`)

- The decision API: `decisionPath(tenantId)`, `decisionRequest`, `decisionResponse`.
- The events that invalidate cached decisions: `ACCESS_EVENTS` and their payload schemas.

A change that is not backwards compatible is a new version next to `access-v1.ts`, never an edit of it.
