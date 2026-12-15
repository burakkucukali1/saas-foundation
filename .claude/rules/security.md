# Security rules

- Secrets never enter the repository or the conversation. Only `.env.example` with placeholder values is tracked. Hooks block `.env*`, keys and `secrets/` paths — they are a safety net, not a security boundary.
- Validate all external input with Zod. SQL uses parameters only; never build SQL from strings.
- Least privilege everywhere: database roles, CI `permissions`, container users, service credentials.
- The tenant is never taken from an uncontrolled client value: the server resolves it and checks membership.
- Logs redact secrets and personal data. Never log tokens, passwords, or full request bodies.
- GitHub Actions are pinned by full commit SHA; Docker images by digest. `pnpm check:workflows` enforces it.
- New dependencies: prefer well-maintained packages; respect the 3-day `minimumReleaseAge` — pin an older version rather than adding exclusions.
