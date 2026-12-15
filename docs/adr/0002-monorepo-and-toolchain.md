# 0002. Monorepo and toolchain

- Status: Accepted
- Date: 2026-12-15

## Context

One repository holds the platform services, the web app, shared packages and tooling. It must be fast to verify locally and in CI, strict, and safe against supply-chain risks.

## Decision

- **Node.js 26** (`.nvmrc`), **pnpm 12** workspaces (`packageManager` in `package.json`), **Turborepo** for task orchestration and caching.
- **TypeScript 6.0.x, pinned.** `typescript@latest` is 7.x, but typescript-eslint 8.x declares `typescript >=4.8.4 <6.1.0` (checked with `npm view` on 2026-12-15). Revisit when typescript-eslint supports newer versions; Dependabot ignores `typescript >=6.1.0` until then.
- Strict compiler options in `@workspace/tsconfig`, including `erasableSyntaxOnly` so repository scripts run directly with Node's type stripping (no build step).
- **ESLint** flat config with typescript-eslint `strictTypeChecked`, **Prettier** for formatting, **Vitest** for tests.
- Exact version pins. pnpm `minimumReleaseAge: 4320` (3 days): versions younger than that are refused. When a fresh version is refused, pin an older one; do not add exclusions.
- Internal packages use one neutral scope, `@workspace/*`, defined in `project.config.json`.

## Consequences

- `pnpm verify` is the single local and CI gate.
- Brand-new releases arrive with a delay of at least 3 days (deliberate).
- Staying on TypeScript 6.0 forgoes TypeScript 7's speed until the lint ecosystem catches up.
