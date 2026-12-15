# Changelog

Foundation changes that products copied from this repository may want to port (docs/adr/0003).

## Unreleased

### Stage 0: repository and working setup

- pnpm workspaces, Turborepo, TypeScript 6.0 strict, ESLint, Prettier, Vitest.
- `project.config.json`, `pnpm project:init`, `pnpm check:names`, `pnpm copy:drill`.
- Claude Code: CLAUDE.md, rules, hooks (protect secret files, format and lint on edit, verify on stop), read-only reviewer agents.
- CI: verify, dependency audit, gitleaks secret scan with self-test, copy drill; workflow pinning check.
- ADRs 0001–0004.
