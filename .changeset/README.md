# Changesets

Versions and changelogs of the workspace packages (docs/adr/0018). Nothing is published to a package
registry: every package is private.

- With a change worth releasing, run `pnpm changeset` and commit the file it writes here (which
  packages, `patch`, `minor` or `major`, one line on what changed).
- `fixed` keeps every `@workspace/*` package at one version: the foundation's version.
- To release, on a stage branch: `pnpm changeset version` (bumps the versions, writes each package's
  `CHANGELOG.md`, deletes the changeset files). Merge it, then push the tag
  `v<version>` on `main` (Claude only after the user confirmed that exact tag, docs/adr/0014). The release workflow checks the tag against the versions, scans and pushes the
  service images to GHCR and creates the GitHub release.
