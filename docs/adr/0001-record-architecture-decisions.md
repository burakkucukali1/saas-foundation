# 0001. Record architecture decisions

- Status: Accepted
- Date: 2026-12-15

## Context

The foundation is copied into several products and worked on with Claude Code. Decisions must survive copies and sessions, and CLAUDE.md must stay short.

## Decision

Record every architecture decision as a short ADR in `docs/adr/`, numbered, using `0000-template.md`. ADRs are never edited after acceptance except to change their status; a new ADR supersedes an old one.

## Consequences

- CLAUDE.md links to ADRs instead of repeating them.
- `pnpm project:init` never rewrites `docs/adr/` (history keeps original names).
- A product copy keeps the foundation ADRs and continues numbering after them.
