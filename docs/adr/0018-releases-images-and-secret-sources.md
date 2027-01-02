# 0018. Release versions and scanned service images from tags; keep secrets in .env and GitHub only

- Status: Accepted
- Date: 2026-12-18
- Amended by: docs/adr/0028 (external secrets such as `GRAFANA_CLOUD_API_TOKEN` cannot be generated: they stay empty in `.env.example`, and the person sets them in `.env`), docs/adr/0047 (the final stage of each image runs `apk upgrade` on its pinned base), docs/adr/0014 as changed on 2026-12-31 (Claude may push a tag that the user confirmed)

## Context

Stage 11 adds CI/CD. Before it:

- CI checked the code, the integration and end-to-end tests, the dependencies and the git history for secrets, but nothing scanned the service images;
- nothing had a version, and nothing was released;
- the local and CI environments both got their secrets from `pnpm env:init`, but no check said that secrets live nowhere else.

The stage's acceptance criteria: a tag publishes the packages and the images; a CRITICAL vulnerability fails the build; no secret exists outside .env and GitHub secrets. Its risk is the permission to publish.

docs/adr/0003 still holds: products start from a copy, and nothing is published to a package registry. A release here versions the foundation itself, and gives a product copy the same release path for its own services.

The owner decided the four open questions:

- packages are versioned, not published;
- the service images are pushed to a private registry;
- the gate fails on a CRITICAL with a fix;
- the environments are configurations, not GitHub Environments.

## Decision

### Versions: Changesets, no registry

- `@changesets/cli` (3.2.0) versions every workspace package and writes its `CHANGELOG.md`. Every package stays private; nothing is published, so there is no npm token.
- `fixed: [["@workspace/*"]]` keeps all packages at one version: the foundation's version. A product copy gets its own scope through `pnpm project:init`.
- `privatePackages: { version: true, tag: false }`. Changesets 3 does not version private packages by default; it creates no per-package tags.
- The root `CHANGELOG.md` stays: it tells product copies what to port (docs/adr/0003). The package changelogs say which version brought a change.
- The service template renders `"version": "__version__"` with the workspace version (`workspaceVersion`, read from `tooling/scripts/package.json`).
  - So `pnpm service:new` makes a service at the current version.
  - `pnpm check:template` compares the sample at that version and ignores the `CHANGELOG.md` that Changesets writes.
- A release, step by step:
  1. On a stage branch, run `pnpm changeset version` and merge it.
  2. The tag `v<version>` is pushed on a commit of `main`, by a person, or by the agent after the user confirmed that exact tag on that commit in the chat (docs/adr/0014, workflow step 6). The agent never creates a GitHub release.
- `pnpm copy:drill` exercises this path on every change:
  1. it adds a changeset in the renamed copy;
  2. it runs `pnpm changeset version`, compares the version with the one the changesets lead to, and runs `pnpm release:check-tag`;
  3. it runs `pnpm verify` at the new version.
- A product copy inherits the foundation's version line, its package changelogs and any pending changeset, renamed to its scope. It goes on from that version. To start at 0.0.0 instead, reset the versions and delete the changelogs in the copy's first commit.

### Images: built, described and gated in every CI run; pushed only by a tag

- **Which images.** Every directory under `services/` with a Dockerfile. A service made by `pnpm service:new` is included. The sample in `examples/` never is.
- **`pnpm images:scan`.** It builds each image with its Dockerfile. Then Trivy reads the saved image (`docker save`; no Docker socket in the scanner) and writes:
  - a CycloneDX SBOM (`<service>.cdx.json`);
  - a JSON vulnerability report (`<service>.trivy.json`).

  Both go to `.tmp/images`.

- **The gate** (`vulnerability-gate.ts`, unit-tested):
  - a CRITICAL vulnerability with a fixed version fails;
  - CRITICALs without a fix and every HIGH are listed in the job summary but do not fail;
  - an image whose scan detected no operating system fails too, so an image Trivy could not read does not pass as clean.

  Our code reads Trivy's report and decides, instead of Trivy's `--exit-code`, so the rule is visible and tested.

- **`pnpm images:selftest`.** It scans a fictional SBOM with one old npm package that has a known CRITICAL with a fix (`minimist@1.2.5`, CVE-2021-44906), and passes only if the gate fails. A scanner that finds nothing, or no database, cannot pass unnoticed.
- **Trivy.**
  - It runs from `ghcr.io/aquasecurity/trivy:0.77.0`, pinned by the digest of its multi-platform index, locally and in CI, like gitleaks.
  - Not from Docker Hub (rate limits), and no Trivy GitHub Action.
  - The container gets no Docker socket, no capabilities (`--cap-drop=ALL`) and no privilege escalation; on Linux it runs as the caller.
  - In March 2026 the Trivy release v0.69.4, Docker Hub images and the `trivy-action`/`setup-trivy` tags were compromised (GHSA-69fq-xp46-6x23).
  - Checked on 2026-12-18:
    - the tag `v0.77.0` exists upstream (commit `4443afa`);
    - the digest is signed by Trivy's own release workflow at `refs/tags/v0.77.0` (keyless cosign; checked with cosign 3.1.7).
  - Its vulnerability database is downloaded at scan time (not pinned): the same image can fail tomorrow when a new CRITICAL with a fix appears. That is the point of the gate.
- **CI.** The job "Container images" runs the selftest and the scan on every pull request and every push to `main`. It keeps the SBOMs and reports as a run artifact for 7 days.

### The release workflow and its permissions

- `.github/workflows/release.yml` runs only on pushed tags `v*.*.*`. Its top-level permission is `contents: read`. Each job asks for one write:
  - **`images`**, with `packages: write`:
    - checks that the tagged commit is on `main` (`git merge-base --is-ancestor`);
    - checks the tag against every package's version (`pnpm release:check-tag`);
    - runs the selftest and the scan with the version as image tag. A CRITICAL with a fix stops the release here, before anything is pushed;
    - logs in to `ghcr.io` with the job's `GITHUB_TOKEN`, through stdin, into a docker configuration folder of the job only;
    - pushes `ghcr.io/<owner>/<project>-<service>:<version>`. It refuses a version already in the registry, refuses when the registry cannot say, and never pushes the `ci` tag;
    - logs out and deletes that folder.
  - **`github-release`**, with `contents: write`: creates the GitHub release for the tag (`gh release create --verify-tag`), with generated notes and the SBOMs and reports attached.
  - Neither job restores a dependency cache: a job that can publish installs from the lockfile alone.
- The check that the commit is on `main` catches a tag set on a stage branch by mistake. A tag-triggered run uses the workflow file of the tagged commit, so it does not stop someone who can push a changed workflow. GitHub Free has no tag rulesets for a private repository.
- Before tagging or confirming a tag, the user reviews every change since the last tag to the code that runs in the publishing jobs (docs/adr/0014):
  - `.github/workflows/release.yml`;
  - `tooling/scripts/src/` (the CLIs in `ci/` and what they import, such as `project/`);
  - the Dockerfiles and the service template;
  - the root `package.json` scripts;
  - `pnpm-lock.yaml` and `pnpm-workspace.yaml` (which dependency code and install scripts run).
- The packages on GHCR keep their default visibility: private for a private repository. Labels link them to the repository (`org.opencontainers.image.source`, `version`, `revision`). No `latest` tag.
- `pnpm check:workflows` now refuses:
  - write permissions at the top level of any workflow, and `write-all` anywhere;
  - write permissions in a job of a workflow that anything but a tag push can start (pull request, branch push, manual run);
  - writes to any scope but `contents` and `packages`, also in a tag workflow;
  - permission values other than read, write or none, and YAML merge keys, which could hide them.

  So the CI workflow can never get them.

- A test reads `release.yml` and `ci.yml` and checks that:
  - the step order is the one above;
  - nothing carries on after a failure;
  - no cache is used in the release jobs;
  - the pull requests run the gate.

### Environments: `local` and `ci` are configurations

- **`local`.** A developer's machine.
  - `pnpm env:init` writes the untracked `.env` from `.env.example`: every secret is generated there, owner-readable only.
  - The services and the web app started by `pnpm web:dev|web:e2e` get their settings from it (docs/adr/0005, 0016).
- **`ci`.** A GitHub runner.
  - The same `pnpm env:init` makes a throwaway `.env` per job, gone with the runner.
  - The only GitHub secret is the automatic `GITHUB_TOKEN`. Pull requests use none.
  - The release jobs use it for GHCR and the release.
- There is no GitHub Environment, and no secret is created in the repository settings. A deployed environment (staging, production) comes with hosting; it gets its own ADR, and its secrets their own store.
- **`pnpm check:secret-sources`** (in `pnpm verify`) keeps it so:
  - every secret-named key in `.env.example` is `__GENERATE__`;
  - every secret-named setting in `infra/compose.yaml` is a required variable `${NAME:?}` from `.env`;
  - workflows use no secret but `secrets.GITHUB_TOKEN`, named one by one: no `secrets.X`, no `toJSON(secrets)`, no `secrets: inherit`. Both the raw text and the parsed YAML are read, so escaped or quoted forms count too;
  - no tracked file is an env file other than `.env.example`, a key or certificate (`.pem`, `.key`, `.p12`, `.pfx`), or under `secrets/`.

  Secret values inside other files remain gitleaks' job, which scans the whole history (docs/adr/0002). That includes the Keycloak realm, which takes its client secret from `.env` (`${WEB_CLIENT_SECRET}`), and secrets passed as command arguments in Compose.

## Consequences

- A product copy releases its own services to its own GHCR namespace under its own name. It needs no configuration, but it carries the foundation's version line (above).
- A new GitHub secret needs this ADR changed first (`ALLOWED_GITHUB_SECRETS`). So does a write permission outside a tag workflow.
- The gate can turn a pull request red without any change in it, when a new CRITICAL with a fix is published for the base image or a dependency. The fix is a base-image or dependency update; the job summary lists what to update. Under docs/adr/0014 such a red job counts as a failed attempt like any other: fix it in the stage (or a stage of its own), and stop after two failed attempts.
- HIGH findings are not gated. At the time of writing, each image has three HIGH findings in the base image's busybox (CVE-2026-124747, fixed in a newer Alpine package). They go away with a refreshed `node:26.15.0-alpine` digest. (Since ADR 0047 the final stage runs `apk upgrade`, which fixed them while no node image had the fix: 0 HIGH on 2026-12-29.)
- Not done, and unverified until the first tag:
  - the release workflow has not run: pushing a tag publishes images, which is the owner's call;
  - the first release is 1.0.0, whose versions Stage 53 set; its tag is not pushed yet.
- Not done:
  - image signing and provenance attestations;
  - attaching the SBOM to the image in the registry (it is attached to the GitHub release);
  - a `latest` or major-version tag;
  - a Changesets bot or "version packages" pull request;
  - pushing from a job that runs no repository code (a separate job that only loads and pushes the scanned images). Today the push runs in the job that installed the dependencies, whose install scripts are denied.

  Each one needs write permissions in more places; decide when hosting comes.

- Verified by:
  - unit tests of the gate, the image names and versions, the tag check, the workspace's versioning, the workflow permission rule, the workflows' step order and the secret checks;
  - `pnpm copy:drill` (version bump and tag check in a renamed copy with a new service);
  - `pnpm images:selftest` and `pnpm images:scan` locally and in CI;
  - `pnpm check:workflows` and `pnpm check:secret-sources` in `pnpm verify`.
