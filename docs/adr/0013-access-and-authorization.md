# 0013. Access: a permission catalog in code, roles and assignments as data, and cached decisions

- Status: Accepted
- Date: 2026-12-16
- Amended by: docs/adr/0017 (the decision-cache listener traces access events; its queues are not scraped), docs/adr/0023 (tenant roles are edited as a whole, with compare-and-set; the roles list carries the whole permission catalog), docs/adr/0024 (`tenancy.members.read` and `tenancy.members.manage`; members other than the owner), docs/adr/0034 (a service's own identity as a second kind of caller; access's service-only operation checks it in presentation), docs/adr/0036 (`access.role.changed.v2` next to version 1, also for a new role; deleting a role is compare-and-set), docs/adr/0057 (one owner, whom nobody can appoint; every member reads members and roles without a role; invitations need `tenancy.members.manage`; the event `tenancy.member.confirmed.v1`), [0060](0060-role-names-and-permission-labels-in-every-language.md) (a role has a key and a name per language), [0067](0067-membership-in-every-decision-and-checks-with-their-write.md) (no permission without a membership; a change and its check are one transaction)

## Context

docs/adr/0004 fixes the authorization model: permissions are defined in code, roles are data, assignments carry a scope, and access is denied by default. Earlier ADRs left three questions to this stage:

- docs/adr/0010: how services learn memberships, and the membership check for the template. Until now a generated service was open to anyone who could reach it.
- docs/adr/0009: per-service token audiences, and an administrative revocation route that needs authorization.
- docs/adr/0007: deny-by-default checks in the template.

Stage 7 must show these properties:

- a table-driven permission × role × scope matrix test passes;
- access is denied by default;
- an assignment cannot cross tenants;
- a role that names a removed permission is flagged;
- a cached decision is forgotten within N seconds of the event that changes it (N = 5).

## Decision

### The catalog is code, in `@workspace/contracts`

- Every permission any service checks is a key of `PERMISSIONS` in `packages/contracts/src/permissions.ts`: `<service>.<resource>.<action>`, with a description for people who build roles. It is the only list. A permission outside it grants nothing, even if a role names it.
- A removed key is never used again for another meaning: roles that still name it would grant it again without review.
- Each generated service has its own block between `// <name>:begin` and `// <name>:end`. `pnpm service:new` inserts the block for the template's notes slice before `// generated-services:end`. `pnpm project:remove-sample` removes the sample's block. A test keeps the sample's block equal to what `service:new` writes.
- System roles are code too. Every tenant has them without creating them. Phase 1 has one: `owner`, with every permission of the catalog. Provisioning (Stage 8) gives it to the tenant's first user. **Done in Stage 8** (docs/adr/0015).
- The decision API and the access events are also in `@workspace/contracts` (`access-v1.ts`). The access service's application layer cannot import that package (`.dependency-cruiser.mjs`). The composition root hands the catalog in, and tests keep the service's event types and payload rules equal to the contract's, and its owner role key in the catalog.

### Roles and assignments are data, in the access service

- `services/access` owns two tables, both under row-level security (ENABLE and FORCE, docs/adr/0010):
  - `roles`: a tenant's own roles, with the permissions they name.
  - `assignments`: one subject, one role (a system role by key, or a tenant role by id), and a scope. The scope is the whole tenant or one resource (`type`, `id`).
- **An assignment cannot cross tenants.** It references its tenant role through a composite foreign key `(tenant_id, role_id) → roles (tenant_id, id)`. A role of another tenant does not exist for it, and deleting a role deletes its assignments.
- The same role for the same scope is stored once per subject (`UNIQUE NULLS NOT DISTINCT`, PostgreSQL 15 and later).
- A new role must name only permissions of the catalog. A role that names one the catalog later dropped keeps the name, grants nothing for it, and is listed with `unknownPermissions` (flagged) until someone edits or deletes it.
- **No escalation:** a caller may give or take away a role only when it holds every permission of that role itself, with a scope that covers the assignment's. The same rule applies to creating, editing and deleting a tenant role (editing needs the permissions before and after, docs/adr/0023). Taking a role away needs this too, so a manager cannot strip an owner.
- **The last owner stays:** removing the tenant's last tenant-wide `owner` assignment is refused (409), so a tenant cannot lock itself out. The check and the delete run in one transaction that first locks the tenant-wide owner rows (`SELECT … FOR UPDATE`), so of two owners removing each other at the same moment only one succeeds.
- The permission check and the write run in separate transactions. A grant taken away from the caller between the two does not stop a change already under way; the window is one request long, and it never crosses tenants. (Closed by [0067](0067-membership-in-every-decision-and-checks-with-their-write.md): both run in one transaction, under the tenant's lock.)
- Lists of assignments return at most 500 (100 by default), oldest first. Paging comes when a product needs it.

### Decisions

- `POST /v1/tenants/{tenantId}/decisions` with `{ permission, resource? }` answers `{ allowed }`.
- The subject is always the verified access token's `sub`, never a value of the body. A body with a `subject` is refused (strict schema).
- The answer is true only when one of the subject's assignments in that tenant names a permission of the catalog and its scope covers the request. A resource-scoped assignment never covers a tenant-wide request. Everything else is false: deny by default.
- The API is versioned in its path. A change that is not backwards compatible gets `/v2` next to `/v1`.
- The access service guards its own operations with its own decisions, inside the use cases. `access.roles.read`, `access.roles.manage`, `access.assignments.read` and `access.assignments.manage` are permissions of the catalog like any other. Its operations are published with bearer security (`authenticated`), not with `x-permission`.

### The membership check (docs/adr/0010)

- Services learn whether a caller may act in a tenant by asking the access service, through a short-lived cache. They do not read tokens' claims for it, and they keep no local read model.
- Being allowed anything in a tenant needs an assignment in that tenant. That is the membership check.
- The tenancy service's memberships and the access service's assignments are kept consistent by provisioning (Stage 8): adding a member gives a role, and removing a member removes their assignments (through events, so caches forget them too). Until then:
  - a membership without an assignment allows nothing;
  - an assignment whose subject is no longer a member, or never was one, still allows. The access service does not check memberships when an assignment is given. This is a known gap, accepted while no product is deployed and Stage 8 is next.
  - **Since Stage 8:** the access service gives the system role named in `tenancy.member.added.v1` and removes all of a subject's assignments on `tenancy.member.removed.v1`, and answers each `member.added` (docs/adr/0015). Provisioning uses this for the owner. Tenancy has no API for other members yet, and an assignment given directly is still not checked against memberships. **Since Stage 17** tenancy has that API (docs/adr/0024); assignments are still not checked against memberships. **Since [0067](0067-membership-in-every-decision-and-checks-with-their-write.md)** an assignment grants nothing without a current membership.

### `@workspace/authz`: the services' side

- Every operation of a generated service declares its `permission`, optionally a `resource` (type, and the path parameter that holds its id), and lives under `/tenants/:tenantId`.
- `registerOperations(..., { authorize: authorizeOperations(client, logger) })` checks each operation once, when the routes are registered. An operation without a permission, with a permission outside the catalog, or with a path without a `:tenantId` segment keeps the service from starting. So does an operation that declares a permission when `registerOperations` gets no `authorize`: a permission is never published without being checked.
- On each request the guard runs after the input is parsed and before the handler. It asks the access service with the caller's own token: 403 when denied, 503 (fail closed) when no decision arrives within 2 seconds. Authentication (`requireAuthentication`) runs before, so a request without a valid token gets 401 and never reaches the access service.
- The OpenAPI document shows the permission as `x-permission` (and `x-permission-resource`), adds bearer security and lists 401, 403 and 503.

### Cache and invalidation

- `createAccessClient` caches decisions, allowed and denied alike, per tenant (compared in lower case), subject, permission and resource: 30 seconds, at most 10 000 entries, the oldest dropped first. A decision fetched while a forget happened is not stored. A check whose tenant is not a UUID or whose subject is not printable ASCII is never cached, so no part of a cache key can contain its separator.
- Any authenticated caller can fill the cache with distinct resources and push out other entries. That costs only extra questions to the access service; per-subject limits come if it matters.
- The access service writes `access.assignments.changed.v1` (`{ subject }`) and `access.role.changed.v1` (`{ roleId }`) to its outbox in the transaction of the change (docs/adr/0012). An assignment change forgets that subject's decisions in that tenant. Deleting or editing a role (docs/adr/0023) forgets the tenant's. Creating a role reports nothing: nobody holds it yet, so no decision changes; it is not observable outside the service until it is given (since docs/adr/0036 it publishes `access.role.changed.v2` for the audit trail, which changes no decision). The names differ on purpose: one event is about a subject's set of assignments, the other about one role.
- Each instance of each service listens on its own exclusive queue `<service>.decision-cache.<uuid>`, which the broker deletes when the connection closes. It accepts only events whose broker-validated `user_id` is `access`. Messages are not acknowledged and do not go through an inbox: forgetting twice is harmless, and a lost one is bounded by the 30-second time to live (an exception to docs/adr/0012, recorded there).
- On every (re)connection the whole cache is forgotten, since events may have passed while it was away. While the broker is unreachable, the time to live alone bounds how long a stale decision lives.

### Tokens and audiences (docs/adr/0009)

- Services forward the caller's access token to the access service, so it verifies the same issuer and the same audience, `api`. Per-service audiences stay deferred: forwarding a token to another service needs the same audience, or a token exchange, which Phase 1 does not need.
- **Known risk:** a service that receives a user's token could replay it to the access service and manage access as that user, until the token expires (5 minutes). Every service is our own code in Phase 1, so this is accepted. The fix, when services are run by others or before production: a separate audience for the management operations, or a token exchange (RFC 8693), or decisions asked with the service's own credential plus the subject.
- `ACCESS_URL` may be `http` inside one private network; anywhere else it must be `https`, since it carries tokens. The configuration (`accessUrl` in `@workspace/authz`) accepts both, refuses a query, fragment or credentials, and the template's README says so.

### Not decided here

- The administrative revocation route of docs/adr/0009 is still not built. The decisions here are per tenant, and ending a user's sessions everywhere is a platform-wide action. It comes with platform administration, decided with the frontend foundation (Stage 9).
- Editing a role came in Stage 16 (docs/adr/0023). Paging the role and assignment lists comes when a product needs it.

## Consequences

- A generated service is no longer open: it requires a token and a decision for every operation. The warnings of docs/adr/0007 and docs/adr/0010 are removed from the template.
- Every request to a service costs one decision, cached for 30 seconds. While the access service is down, uncached requests answer 503.
- Every new permission is a code change in `@workspace/contracts`, reviewed like other code. A product's own roles stay data.
- Abstractions and their second implementations:
  - The `AccessStore` port has a PostgreSQL and an in-memory implementation.
  - The domain's `Catalog` has the contracts' catalog and the tests' fictional one.
  - `RegisterOperationsOptions.authorize` exists because the access service itself registers its operations without it.
- Verified by tests:
  - **Matrix:** `services/access/test/domain.test.ts` checks every cell of 5 roles × 2 scopes × 5 permissions × 4 targets against an explicit list of allowed cells.
  - **Deny by default:** the decisions with no assignment, with an unknown permission and in another tenant (`services/access/test/access.test.ts`). In the template, 403 without the permission and 503 without an answer (`examples/sample/test/http.test.ts`). The app refuses to start with an operation without a permission (`packages/authz/test/operations.test.ts`).
  - **No crossing tenants:** a role of another tenant is refused by the use case and by the composite foreign key, and RLS keeps unfiltered queries to their tenant (`services/access/test-integration/postgres-access-store.test.ts`).
  - **Flagged roles:** `unknownPermissions` in the domain, the use case and the HTTP list.
  - **No escalation:** giving, taking away, creating and deleting, by permissions and by scope (`services/access/test/access.test.ts`); the last owner is kept, also against two concurrent removals (`services/access/test-integration/postgres-access-store.test.ts`).
  - **N = 5 seconds:** `packages/authz/test-integration/invalidation.test.ts` against RabbitMQ, including two instances and a spoofed publisher. End to end, `services/access/test-integration/decision-cache.test.ts` gives and takes away an assignment, and deletes a role, over HTTP; another service's cached decision follows within 5 seconds, through the outbox, the relay and the broker.
  - **Tooling:** `tooling/scripts/test/catalog.test.ts` and `remove-sample.test.ts`; `pnpm copy:drill` generates a service and removes the sample.
