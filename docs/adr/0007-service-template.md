# 0007. Generate services from one template and enforce their dependency rules

- Status: Accepted
- Date: 2026-12-15
- Amended by: docs/adr/0010 (tenant-scoped transactions and row-level security), docs/adr/0012 (outbox, relay and RABBITMQ_URL), docs/adr/0018 (every services/* image is scanned and released; the template takes the workspace version), docs/adr/0022 (editors resolve the template through a link to the sample's dependencies), docs/adr/0029 (the template's outside dependencies come from pnpm's default catalog)

## Context

Phase 1 needs several platform services (tenancy, access, ...), and every product copied from the foundation adds its own. Without a template, each service would wire configuration, logging, telemetry, HTTP, PostgreSQL, migrations, shutdown and its image a little differently. Clean architecture (docs/adr/0004) only holds if something checks it: a reviewer misses a `pg` import in a use case. And OpenAPI documents that are written by hand drift from the code.

## Decision

- **Template and sample.** `tooling/service-template` holds a complete service with one example slice (notes). Its placeholders are `__name__` (the service name, also its database and role prefix) and `__location__` (`services` or `examples`). The manifest is stored as `package.json.template`, so the template is not a workspace package.
  - `examples/sample` is the template rendered for `sample`, and it is a real workspace package. Its lint, typecheck, unit, integration and image tests cover the template.
  - `pnpm check:template` (in `pnpm verify`) fails when the two differ, so a change must be made in both places. It skips when `examples/sample` has been deleted (docs/adr/0003).
  - Real services (tenancy, access, and so on) are generated in their own stages, not here.
- **Generator.** `pnpm service:new <name> [--example]` writes `services/<name>` (or `examples/<name>`) and formats it.
  - Names are 2–30 lowercase letters and digits starting with a letter, the same rule as the database provisioning script.
  - Reserved names:
    - the names of shared packages and infrastructure;
    - the names whose provisioning would take over a database: `postgres`, `template0`, `template1` and `keycloak`;
    - `pg`, because PostgreSQL reserves role names starting with `pg_`;
    - `guest` and `admin`, the broker's built-in user and local administrator.
  - It refuses a name that already exists in either location, since the package, database and roles all derive from it.
  - It prints the manual steps: replace the slice, add the database, the broker user (`SERVICES` in `infra/rabbitmq/provision.sh`, docs/adr/0012) and their passwords to `infra/`, run `env:init` and `infra:provision`. The service's `RABBITMQ_URL` uses its own broker user. `pnpm verify` checks that the two provisioning scripts and compose list the same services.
  - The copy drill runs it for a new name, then installs and verifies the copy.
- **Layers.** `src/domain` (pure rules) ← `src/application` (use cases and ports) ← `src/infrastructure` (adapters such as the PostgreSQL repository) and `src/presentation/http` (operations and handlers).
  - `src/main.ts` is the composition root that joins the outer layers. The rules cover only the layer folders, so review must check that no other file at the `src/` root joins them.
  - `src/migrate.ts` and `src/openapi-cli.ts` are the other entry points.
- **Dependency rules.** dependency-cruiser runs as `pnpm check:deps` in `pnpm verify`, with the rules in `.dependency-cruiser.mjs`:
  - no circular imports;
  - no unresolvable imports in production code, so every other rule sees every import, type-only ones included;
  - the domain imports only its own domain;
  - the application layer imports only the domain, the application layer and zod. This is an allowlist, so a new adapter library or a Node built-in cannot slip in;
  - presentation and infrastructure don't import each other;
  - presentation does not import the `db` package, pg or node-pg-migrate;
  - infrastructure does not import the `http` package or Express;
  - no service imports another service or an app, and no app imports a service (use its API or events);
  - packages and tooling never import services, examples or apps;
  - nothing outside `examples/` imports `examples/`;
  - production code never imports tests, the `testing` package or `tooling/`;
  - production code never imports devDependencies at run time.
  - Packages are matched both through pnpm's links and through their real paths (`node_modules/.pnpm/...`), and so are their `@types/` packages.
  - A wrapper passes only the folders that exist, because a copy may have no `services/` or `apps/` yet.
- **OpenAPI from Zod.** Each operation is declared once, in `@workspace/http`'s `ApiOperation`: id, method, path, Zod schemas for params, query and body, responses, and problem statuses.
  - `buildOpenApiDocument` produces an OpenAPI 3.1.1 document from it with Zod 4's `z.toJSONSchema` (draft 2020-12; unrepresentable types throw).
    - It adds the problem+json error responses and the health endpoints.
    - It refuses a path whose placeholders differ from the params schema.
    - It refuses Express 5 optional or wildcard paths, because it cannot describe them.
  - `registerOperations` mounts the handlers:
    - it parses params, query and body with the operation's own schemas before calling the handler, so a handler cannot validate against a different schema than the published one;
    - the handler map is typed by operation id, and each handler's input is typed by its operation's schemas;
    - it fails at start-up when a handler is missing or extra.
  - Each service commits its `openapi.json`. A unit test fails when it differs from the generated document (`pnpm --filter <service> openapi` regenerates it).
  - Not a library such as zod-to-openapi, because ours is under 300 lines over Zod's own converter, with nothing to keep in step with Zod releases.
  - The health endpoints are described in this builder and mounted by `createHttpApp`: two places in one package, so review must keep them in step.
- **Server lifecycle.** `startServer` in `@workspace/http` is shared by every service:
  - it sets header, request and keep-alive timeouts (10 s, 30 s, 5 s), which a service can override;
  - Node checks the header and request limits only every `connectionsCheckingInterval`, which is 30 s by default.
    - Measured: with the default interval, a 300 ms header limit was still not enforced after 3 s. With a 100 ms interval, the server answered 408 after 321 ms.
    - So the interval is set to 1 s, and a test checks that the 408 arrives within the limit;
  - on SIGTERM or SIGINT it stops accepting connections and closes idle ones;
  - after a time limit (10 s) it closes the remaining connections, then closes the pool and flushes telemetry;
  - a second signal exits at once.
- **Migrations** are a separate start-up step that runs as the migrator role (`node src/migrate.ts`, same image). The service itself connects as the app role and never migrates. The image test shows the migration step refusing the app role.
- **Image.** A multi-stage `Dockerfile` per service, built from the repository root:
  - `turbo prune <service> --docker` keeps only the service and its workspace dependencies, with a pruned lockfile;
  - `pnpm install --frozen-lockfile --prod` installs the dependencies;
  - the pruned tree still holds development-only workspace folders (`tooling/`, `packages/testing`), so they are removed;
  - the result keeps the workspace layout and pnpm's symlinks, because the packages ship TypeScript source and Node strips types only outside `node_modules` (docs/adr/0006);
  - it runs as the unprivileged `node` user, with root-owned, read-only code;
  - it contains no npm, npx, corepack or yarn;
  - base images are pinned by digest. `pnpm check:workflows` now checks this in every Dockerfile, the template's included;
  - the root `.dockerignore` is an allowlist and excludes tests, `.env*`, keys and `secrets/`.
- **Image smoke test.** `test-integration/image.test.ts` runs in `pnpm test:integration` and therefore in the CI `integration-services` job. It builds the image with the Docker CLI and runs the migration and the service against a Testcontainers PostgreSQL on a private network. It checks:
  - that the migration step exits with code 0, and that it refuses the app role;
  - the API;
  - the user id and that the code is read-only;
  - the symlinks;
  - that the image contains no tests, `.env`, git history, `tooling/`, `packages/testing` or package managers;
  - the logs;
  - a graceful SIGTERM with exit code 0.
  - Testcontainers' own image build was not used, because it walks the whole context, `node_modules` included, before applying `.dockerignore`.
- **Provisioning for tests.** `startTestPostgres({ extraServices })` and the provisioning script's optional `EXTRA_SERVICES` create databases and roles for services that the local stack does not know, such as the sample.
  - Both validate each name by the same rule as above.
  - Both refuse PostgreSQL's and Keycloak's databases, `pg`, and repeated names. The script also refuses the services it already provisions; since docs/adr/0010, `startTestPostgres` skips them instead, so a generated platform service can name itself.
  - The script splits the list without glob expansion.

## Consequences

- A new service is one command, and the same checks cover all services from the start. A change to the template has to be made in the sample too; `check:template` points at the files that differ.
- The dependency rules are tested: fixture trees break each rule through relative imports, pnpm links, pnpm's real paths and type-only imports (`tooling/scripts/test/check-deps.test.ts`).
- `examples/sample` costs one image build in the CI `integration-services` job.
- **Not done yet:**
  - ~~**No authentication or authorization in the template.**~~ Done:
    - Stage 5 (docs/adr/0010): `tenant_id`, row-level security (ENABLE and FORCE), an index that starts with `tenant_id`, and a tenant-scoped transaction in the repository, in both the template and the sample.
    - Stage 7 (docs/adr/0013): every operation requires an access token and names a permission, which the access service must allow in the tenant of the path (deny by default). `service:new` adds the new service's permissions to the catalog in `@workspace/contracts`.
  - **Image scanning.** docs/adr/0004 plans vulnerability scanning of the images in CI. It is unverified until then; the images are only built and tested.
  - **Build tools.** pnpm and turbo are installed in the build stages by exact version, without integrity hashes and without the 3-day release-age check. They are not in the final image.
- Service names are per service, not per product, so `project.config.json` is unchanged and `project:init` does not rename them.
- **Verified by:**
  - unit tests:
    - `@workspace/http` openapi and server;
    - the sample's domain, use cases and HTTP layer;
    - the template generator, its CLI refusals, the real template rendered for another name, and the drift check;
    - the dependency rules;
    - the Dockerfile digest check;
    - the provisioning script's name checks;
  - integration tests:
    - the sample's repository against PostgreSQL, with table ownership and the app role's limits;
    - the image smoke test;
    - extra service provisioning;
  - `pnpm check:template`, `pnpm check:deps` and `pnpm check:workflows`;
  - `pnpm copy:drill`, which generates a service in a renamed copy and verifies it.
  - The SIGTERM test of `startServer` and the provisioning script test are skipped on Windows and run on Linux in CI.
