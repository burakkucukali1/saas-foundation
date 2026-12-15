---
paths:
  - '**/*.{ts,tsx}'
---

# TypeScript rules

- Strict compiler settings come from `@workspace/tsconfig`; do not weaken them per package.
- TypeScript is pinned to 6.0.x (docs/adr/0002). Do not upgrade it without updating the ADR.
- No `any`, no non-null assertions, no `as` casts on external data. Parse external input (HTTP, env, messages, files) with Zod at the boundary; inside, trust the types.
- `erasableSyntaxOnly`: no `enum`, no `namespace`, no parameter properties. Use union types and `as const` objects.
- Use `import type` for type-only imports. Relative imports in Node-run scripts include the `.ts` extension.
- Exported functions declare return types. Prefer small pure functions; keep I/O at the edges.
