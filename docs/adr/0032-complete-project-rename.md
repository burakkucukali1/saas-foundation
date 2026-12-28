# 0032. Rename every spelling of the project, its display name and its telemetry namespace

- Status: Accepted
- Date: 2026-12-28
- Amends: docs/adr/0003 (what `pnpm project:init` renames), docs/adr/0017 (the `job` label)

## Context

`pnpm project:init --name X` rewrote the kebab-case name and the package scope, and `copy:drill`
failed on either one left over. Three gaps remained:

- The web app's title ("SaaS Foundation", in every locale) is a name for people, not the kebab-case
  name, so the rename did not touch it.
- Code may spell the name differently (`saas_foundation`, `SAAS_FOUNDATION`, `saasFoundation`,
  `SaasFoundation`). None does today, but nothing would have caught one.
- Telemetry carried no product name at all: services report `tenancy`, `access`, …, and the
  Grafana folder was "Platform". Two products exporting to one Grafana Cloud stack (docs/adr/0028)
  would mix their series, traces and logs.

The README said a later stage would extend the rename to OpenTelemetry and Grafana; none did.

## Decision

- `project.config.json` gets `displayName`, the name people read. `project:init` takes
  `--display-name`; without it a new name gives one ("acme-crm" becomes "Acme Crm"), and the same
  name keeps its display name. The rename replaces it exactly, as a whole phrase, before any other
  rule (it may hold a spelling of the name: "Acme Inc"). It is the web app's title and the Grafana
  folder of the dashboard and the alert rules, quoted in YAML. A one-word display name gets a
  warning: every such word is renamed with it.
- The rename and the leftover scan cover the name in kebab, snake, SCREAMING, camel and Pascal case,
  each as a whole word (`_` may follow, in camel and Pascal case a capital, and Pascal case may end
  an identifier: `createAcmeCrm`), plus the display name and the scope, also on its own (`@acme`).
  A one-word name is renamed once per distinct spelling. Prose such as "a SaaS foundation" in
  `CLAUDE.md` is a description, not the display name, and stays.
- A name may not be a word of the database, the infrastructure or the code (`tenant-id`,
  `postgres`, `app`, `outbox`, …), a folder name under `services/`, `packages/`, `apps/`,
  `examples/` or `tooling/`, a service's role (`<service>-app`, `<service>-migrator`), or a word of
  the schema: its kebab, snake or SCREAMING spelling may not appear as a whole word in a migration
  or under `infra/postgres/` (read from the files, so a new migration reserves its words). The next
  rename would rewrite every whole word of it in the code but not in the schema. A current name
  that fails this (taken before the check) gets a warning.
- A display name may not equal the name in PascalCase (`Acme` for `acme`): it is renamed first and
  everywhere, code included. A one-word name therefore needs `--display-name`. Pascal case ends an
  identifier only for a name of two words or more (a one-word `store` leaves `SessionStore`).
- The scope is not checked against these words: it always carries its `@`.
- Every local service and the web app get `OTEL_RESOURCE_ATTRIBUTES=service.namespace=<name>`,
  from `project.config.json` at run time. The service names stay per service, like the database
  and role names and Keycloak's client ids. Under the OpenTelemetry-to-Prometheus mapping the
  `job` label becomes `<name>/<service>` (`saas-foundation/access`); the dashboard and the alert
  rules group by `job` and need no change. A deployment outside this repository sets the same
  attribute itself.
- The allowed places for an old name stay those of docs/adr/0003: `docs/adr/`, `CHANGELOG.md` and
  `FOUNDATION_BASE`. `copy:drill` fails on any other. Database migrations (every `migrations/`
  folder) and `infra/postgres/` are never rewritten either: they hold names per service, and a
  migration that already ran must not change.
- A file is not renamed onto one that exists: the rename checks every file name first and stops
  before it writes anything.

Recommended over:

- **A product name in every service name** (`saas-foundation-tenancy`): it would change every log
  query and trace search, and `service.namespace` is the attribute OpenTelemetry defines for it.
- **A deny list of known places** (the messages files, the Grafana files): it misses the next place.
  The scan reads every file the copy has.

## Consequences

- A copy's title, Grafana folder, Prometheus jobs and every spelling of its name are its own after
  one command, and `copy:drill` proves it on every CI run.
- In a shared Grafana Cloud stack only Prometheus's `job` tells two products apart by default. Logs
  and traces carry the namespace as an attribute (`service.namespace`); which labels the stack
  indexes for it is unverified, so a query there should filter on it.
- Queries that select one service by `job` name the project: `job="saas-foundation/access"`. The
  rename rewrites them. Loki keeps `service_name`, and Tempo `resource.service.name`.
- An English word that happens to be a spelling of a one-word name (a product called `acme` and the
  word "Acme") is renamed too. Choose a name that is not a common word.
- Verified by:
  - unit tests in `tooling/scripts/test/names.test.ts`: the display name and each spelling are
    renamed, longer words are not, a one-word name is renamed once per spelling, a display name
    holding the name is renamed whole, `.` `+` `&` are literal, each spelling and the display name
    left behind is reported, the history files, migrations and `infra/postgres/` are left alone,
    reserved names are refused, an existing file is not overwritten, and `project:init`'s
    arguments (`targetConfig`) keep what was not given;
  - `tooling/scripts/test/local-services.test.ts`: the namespace of a local service and of the
    web app;
  - `pnpm copy:drill`;
  - `apps/web/e2e/observability.spec.ts`: Prometheus has the access service's metrics under
    `job="saas-foundation/access"`, and the 5xx rule's query returns that job.
