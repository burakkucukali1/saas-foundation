# 0015. Provision tenants with an orchestrated saga, and route silo tenants to their own databases

- Status: Accepted
- Date: 2026-12-16
- Amended by: docs/adr/0024 (members other than the owner, through the tenancy members API), docs/adr/0039 (`POST /tenants` runs the saga for a signed-in user without a tenant; the saga stores its origin), docs/adr/0052 (`tenancy.member.added.v1` may carry the role an invitation offers), docs/adr/0057 (one owner, whom nobody can appoint; every member reads members and roles without a role; invitations need `tenancy.members.manage`; the event `tenancy.member.confirmed.v1`)

## Context

Earlier ADRs left these to provisioning (Stage 8):

- docs/adr/0010: creating tenants and memberships; routing to silo databases (until now placement was recorded only); a taken slug must reach callers as a generic conflict.
- docs/adr/0012: the tenancy service gets an outbox when it first publishes; consumers do not check that a tenant exists or is active.
- docs/adr/0013: the tenant's first user gets `owner`; memberships and the access service's assignments must stay consistent (adding a member gives a role, removing one removes their assignments).

Stage 8 must show these properties:

- running `pnpm cli tenant create` end to end creates an active tenant with an owner assignment;
- a failure injected at step N leads to compensation, and the tenant is marked `failed`;
- running it again is idempotent;
- a silo tenant's rows are in its own database, as the registry records.

The risk is partial provisioning: a tenant that exists in some places and not in others.

## Decision

### An orchestrated saga, run by an operator CLI

- Provisioning involves the tenancy service, the access service and the databases of the tenant-data services. It is a saga with an orchestrator, not a chain of events: one place knows the steps, their order and how to undo them.
- The orchestrator is a CLI in the tenancy service: `services/tenancy/src/cli.ts`. From the repository root, `pnpm cli tenant create --slug <slug> --name <name> --owner <user id> [--placement pool|silo]` runs it against the local infrastructure.
  - There is no HTTP route for provisioning. Self-service sign-up would need one, with its own abuse controls; Phase 1 does not need it. (Amended by ADR 0039: `POST /tenants` runs the saga for a signed-in user with a verified address who belongs to no tenant, as a pool tenant they own; the event names its origin.)
  - The CLI writes through the tenancy service's app role, under the same row-level security as the service.
  - It relays the tenancy outbox in-process and publishes what is pending before it exits. What it cannot publish (broker down) waits in the outbox for the next run.
- The saga's state is in the tenancy database: `tenants.status` (`provisioning` | `active` | `failed`; tenants that existed before are `active`) and `provisioning_sagas` (owner, steps done, state, attempts, last error).

### Steps and compensation

| Step        | Work                                                                                                                              | Undo                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `register`  | The tenant (`provisioning`) and the saga's state, in one transaction.                                                             | None. The tenant stays, marked `failed`, so the slug's history is kept.     |
| `databases` | Silo tenants only: a database for each tenant-data service, created and migrated (below).                                         | Drop those databases.                                                       |
| `owner`     | The owner's membership and `tenancy.member.added.v1` (`systemRole: owner`), then wait for the access service's answer (below).    | Delete the membership and publish `tenancy.member.removed.v1`.              |
| `activate`  | In one transaction: the tenant `active`, the saga `completed`, and `tenancy.tenant.provisioned.v1` (`placement`). The pivot step. | None: once it has committed, the tenant is live and nothing is compensated. |

- Every step and every undo can run again without harm: `CREATE DATABASE` ignores an existing database, the membership insert ignores a duplicate, `DROP DATABASE IF EXISTS`, and the access service gives a role at most once.
- A step that fails is undone together with the steps before it, in reverse order. Before the first undo, the saga becomes `compensating`, in a transaction that locks the tenant and refuses an active one. The tenant and the saga are then marked `failed`, with the error's name and message, passed through the logger's redaction.
- A run that finds a `compensating` saga (an undo that failed or stopped half-way) never goes forward from it: it runs every undo again, marks the tenant failed, and retries from the start. So no run activates a tenant whose owner or silo databases were taken away. When the saga cannot even be marked `compensating`, nothing is undone and it stays `running`; the next run resumes it.
- `activate` acts only on a tenant that is being provisioned, and does nothing for one that is active already. When its answer is lost (a dropped connection after the commit), marking the saga `compensating` finds the tenant active: the run counts as done and nothing is undone. `fail` never applies to an active tenant.

### Running again

- An `active` tenant with the same request is returned as it is: nothing runs again.
- A `provisioning` tenant (a run that stopped half-way, for example a killed process) resumes at the first step not done.
- A `failed` tenant is retried from the start, with the same tenant id and one more attempt.
- The same slug with another name, owner or placement is a conflict. So is a slug used by a tenant that provisioning did not create. Both answer generically ("the slug is taken" or "provisioned with another …"), and the CLI exits with 2.
- A second run for a slug that a running one holds is refused (exit 2): a PostgreSQL advisory lock per slug, held on a connection of its own for the whole run. It ends with the session if the process dies. It also ends if only that connection drops, without the run noticing (accepted): a second run could then overlap the first. The store does not rely on the lock for safety. Under the tenant row lock, `activate` refuses a saga that is not `running`, reading it in a statement of its own after the lock so that it sees what a compensation committed. `restart` takes back only a failed tenant, and `fail` never touches an active one.
- The CLI looks a tenant up by slug before it knows the tenant's id. A read-only policy on `tenants` allows that in a transaction that sets `app.provisioning` to `on`. Like `app.outbox_relay` (docs/adr/0012), only the service's own code sets it.

### The owner, through events

- The access service handles `tenancy.member.added.v1` (gives the named system role across the tenant, once) and `tenancy.member.removed.v1` (removes all of the subject's assignments in the tenant, the last owner's too). Both publish `access.assignments.changed.v1` when something changed, so caches forget.
- **Order:** both events carry a `version`, taken from a sequence in the tenancy database in the transaction that writes them. Access keeps the last version it applied per tenant and subject (`membership_versions`, rows kept after a removal) and ignores an older event. Events can arrive out of order (retries, parallel handling), and this keeps a late `member.added` from giving back a role a later `member.removed` took away, and the other way round.
- For every `member.added` it applies, it answers `access.membership.applied.v1` with `requestId`, the event's id. A stale one gets no answer: a newer change exists, so the run that waited for it has given up already.
- The CLI binds an exclusive, temporary queue `tenancy.provisioning-replies.<uuid>` to that event type before it publishes anything. It counts only answers that RabbitMQ marks as published by the `access` user. There is no inbox: an answer only ends a wait.
- Without an answer within `OWNER_CONFIRMATION_TIMEOUT_MS` (default 30 s) the step fails and is compensated. The message asks whether the access service is running.

### Silo placement

- **Which services:** tenant-data services, those made from the template. Their migrations create the placement read model (below). Platform services (`access` and later the others) keep every tenant in their own database.
- **Silo databases:** `<service>_<tenant id as 32 hex digits>`, owned by `<service>_migrator`. `<service>_app` may connect. The privileges and default privileges are those of the service's own database (`createSiloDatabase` in `@workspace/db`).
  - They are created by an administrator connection: locally the superuser. They are migrated with the service's migrations as its migrator.
  - A service's migration step migrates its own database and then every silo database of the service (`migrateServiceAndSilos`). The migrator's guard accepts a silo database of its own service and nothing else.
- **The CLI's configuration:** `ADMIN_DATABASE_URL`, `SILO_SERVICES` (`name=migrations folder`, comma-separated) and `<NAME>_MIGRATION_DATABASE_URL` for each. `pnpm cli` finds the tenant-data services in `services/` and `examples/`, and passes those the local infrastructure provisions. A silo request without any is refused.
- **How services learn the placement:** from `tenancy.tenant.provisioned.v1`, into the table `tenant_placements` in their own database. It is filled by the placement consumer of `@workspace/tenancy`.
  - A tenant without a row is not served: 503 (fail closed). Its data could be in a silo the service does not know yet.
  - A placement never changes once recorded. Another one for the same tenant is an error, and after its retries the event goes to the dead-letter queue.
- **Routing:** `tenantPools` in `@workspace/tenancy` is the tenant-aware connection factory.
  - A pool tenant gets the service's pool.
  - A silo tenant gets a pool on its own database, once per instance, after the same row-level security check as at start-up. Each silo pool has its own outbox relay. At start-up the service opens a pool on every silo database it has (`openSilos`), so events an earlier instance left in a silo's outbox are published without waiting for a request. An unreachable database does not stop the start (docs/adr/0010). A silo dropped by a compensation while an instance has it open leaves that instance's relay retrying until it restarts (accepted).
  - Event handlers that write tenant data must get the tenant's pool from `tenantPools` too. `startConsumer` runs the inbox and the handler on the service's pool, which is right for the placement consumer and wrong for a silo tenant's data.
  - Silo tables keep `tenant_id` and row-level security: a silo is a second wall, not a replacement for the first.

### The registry serves only active tenants

- `GET /me/tenants` and `GET /tenants/{tenantSlug}` show only `active` tenants. To callers, one that is being provisioned, or that failed, does not exist (403).

## Consequences

- A partial provisioning is visible in one place (`provisioning_sagas`), and running the same command again finishes or undoes it.
- How this is verified:
  - **Unit tests** (`services/tenancy/test/provisioning.test.ts`): a failure injected at each step, for pool and silo tenants, is compensated, and the tenant ends `failed`, with no silo database, no membership and no `tenant.provisioned` event. The undo runs in reverse. A missing answer from access is compensated. A failing undo leaves the saga `compensating`, and the next run finishes the undo before it retries, giving the owner back; when the saga cannot be marked `compensating`, nothing is undone. A lost answer of a committed activation leaves the tenant active. Running again returns an active tenant, retries a failed one with the same id, and resumes a half-done one. Another request for a slug, or a slug taken by another tenant, is refused. A held lock is refused.
  - **End to end** (`services/tenancy/test-integration/provisioning.test.ts`): the CLI as a separate process, against real PostgreSQL and RabbitMQ, with the access service's production image. It shows:
    - an active pool tenant whose owner holds `owner` in the access database;
    - an idempotent second run, and a refused conflicting one;
    - a silo tenant whose database was migrated, whose placement the tenant-data service learned from the event, and whose rows land in the silo and not in the service's database;
    - a lock held by another run that is refused;
    - a failure at activation, undone in the tenancy database, in the access database (through `member.removed`) and in PostgreSQL (the silo dropped), then retried by the CLI;
    - the lookup policy, which reads only with its setting and changes nothing;
    - a slug of a tenant provisioning did not create, refused (exit 2);
    - a silo migration that fails: exit 1, the tenant `failed` and the half-migrated database dropped;
    - the same with an undo that fails too: exit 1, a message that says so and names both errors, the saga `compensating`, and the next run finishing it (Stage 66);
    - a silo request without tenant-data services, refused before anything is written.
  - **The store** against real PostgreSQL: a second activation adds no event; failing or compensating an active tenant changes nothing; a failed tenant cannot be activated; its last error keeps no connection string.
  - **The owner's answer** (`services/tenancy/test-integration/owner-confirmations.test.ts`, real RabbitMQ): an answer from access ends the wait, also one that came first; a forged answer routed by another service, an invalid one and one to another request do not. The forged case was checked to fail without the publisher check.
  - **Others:** the access service's consumer tests (owner given once, each new request answered and a redelivery not, a forged event ignored, everything removed on `member.removed` in that tenant only, a late older `member.added` ignored); `packages/tenancy` against real PostgreSQL (routing, the row-level security check of a silo, placements); the sample's tests (503 for an unknown tenant, silo notes and outbox in the silo).
- **Accepted:**
  - The compensation of the owner step travels by event and is not confirmed: the tenant is marked `failed` before access has taken the role away. A failed tenant is not served, and the versions keep a retry consistent.
  - The provisioning CLI runs the tenant-data services' migrations from their folders, with their migrators' credentials. It works from a checkout of the repository, where all of them are. A deployment needs an image or job that holds every tenant-data service's migrations, and the migrators' credentials are then in one place. The alternative, each service migrating its new silo itself and confirming by event, is a larger change; it is deferred until there is a deployment.
  - The CLI uses the tenancy service's app role and broker user. Code that can write the tenancy outbox as that role can make anyone the owner of any tenant. A compromised service is outside the trust model of docs/adr/0010 and 0012; a separate role and broker user for the CLI is deferred.
  - Tenants created before this stage have no placement in the tenant-data services, which answer 503 for them. No deployment has any; a local database with such tenants is reset (`pnpm infra:reset --yes`) or its tenants are provisioned again under new slugs.
  - Locally the administrator connection is the superuser. Elsewhere it should be a role that may create databases and belongs to the migrators' roles, not a superuser.
  - Each instance of a tenant-data service opens a pool per silo tenant it serves (4 connections by default, `siloPoolSize`): connections grow with silo tenants × instances.
  - The tenancy service itself runs no outbox relay; only the CLI publishes. Events left in its outbox wait for the next CLI run.
  - The CLI needs the access service running against the same broker and database server. No local command starts services yet, so `pnpm cli` against the local infrastructure reaches the owner step and fails there (compensated) until one does. That was not run (unverified); the wrapper's environment is unit-tested, and the CLI itself is tested end to end.
- **Deferred:**
  - Members other than the owner: the access service handles `member.added` and `member.removed` for anyone, but tenancy has no API that adds or removes members yet. **Done in Stage 17** (docs/adr/0024): the members API adds them without a system role, and the role is given through access.
  - Silo databases for a tenant-data service added after its silo tenants were provisioned: a backfill command that creates and migrates them.
  - Moving a tenant between placements, and deleting tenants.
  - A self-service sign-up route.
