# 0008. Redis as a foundation component

- Status: Accepted
- Date: 2026-12-15

## Context

The Phase 1 plan (docs/adr/0004) left out a key-value store. The web app's backend-for-frontend (Stage 4, docs/adr/0009) needs server-side sessions that can be revoked at once, and products copied from this foundation will want short-lived shared state (locks, rate limits, caches). Redis is part of the chosen stack.

## Decision

- **Redis 8.6** (`redis:8.6.10-alpine`, pinned by digest like every image) in `infra/compose.yaml`, driven only through the `pnpm infra:*` scripts (docs/adr/0005). The host port is `portBase + 379` and binds to **127.0.0.1** only.
- **Hardening:** the container runs as the image's unprivileged `redis` user (uid 999) with `cap_drop: [ALL]`, `no-new-privileges` and a `pids_limit`. Persistence is append-only (AOF, `appendfsync everysec`) in the `redis-data` volume.
- **ACL users, no shared password:** the `default` user is disabled. `admin` (all commands) is for the healthcheck and operators. Each consumer gets its own user, limited to keys under **`<project name>:<consumer>:`** and to an **allow-list of the commands it uses**. Categories are too wide: `@scripting` also grants server-wide `FUNCTION` and `SCRIPT` management, and `@read` grants `DBSIZE`; checked with `ACL DRYRUN` against the pinned image. The first consumer is `web`: `GET SET GETDEL DEL PEXPIRE ZADD ZREM ZRANGE ZREMRANGEBYSCORE EVAL MULTI EXEC DISCARD` plus connection commands. The key boundary also applies to commands that scripts call. Passwords come from `.env` (`REDIS_ADMIN_PASSWORD`, `REDIS_WEB_PASSWORD`, created by `pnpm env:init` as base64url; quotes, `$`, `\` and backticks would break the shell command line). The ACL is set with `--user` arguments on the command line. Redis rewrites its process title, so the passwords do not show in `ps`.
- **No eviction:** `maxmemory 256mb` with `maxmemory-policy noeviction`. A full Redis refuses writes (logins fail) instead of silently dropping keys. Eviction must stay off for the session keyspace: an evicted session index would let a revocation miss live sessions (docs/adr/0009).
- **Single node:** standalone Redis (or Sentinel), not Cluster. Session revocation runs a script that builds key names, and transactions span several keys; the revocation script carries the `no-cluster` flag so that a Cluster refuses it loudly.
- **Names derive from `project.config.json`:** the key prefix is the project `name` and the port derives from `portBase`, so there are no new fields. `pnpm project:init` renames the prefix with the other occurrences of the name. `pnpm check:names` parses the `--user` arguments of the Redis command: every user except `admin` may only have the key pattern `~<name>:<user>:*` (no `allkeys`, no other pattern, no `%R~`/`%W~` selectors).
- **Tests:** `pnpm infra:test` checks the stack: no unauthenticated access, admin `PING`, the `web` user's key boundary (also inside scripts), refused commands (`FLUSHALL`, `KEYS`, `SCAN`, `CONFIG`, `ACL`, `FUNCTION`, `SCRIPT`, `FCALL`, `DBSIZE`, `SELECT`, `INFO`), `noeviction`, the unprivileged user and AOF. `@workspace/testing` has `startTestRedis()`: a Testcontainers Redis with the same image, command and ACL, read from `infra/compose.yaml` (each `REDIS_<USER>_PASSWORD` variable is a user), for package integration tests.
- New consumers (rate limiting, caches) add a user with their own prefix and command allow-list in `infra/compose.yaml`, a `REDIS_<USER>_PASSWORD` in the service environment and in `.env.example`, and tests for the boundary.

## Consequences

- One more container locally and in the CI infra job (`pnpm infra:up` / `pnpm infra:test`), small next to Keycloak.
- `pnpm infra:down` and `pnpm infra:reset` work before `pnpm env:init` has added new variables: they pass placeholders for missing keys, since stopping needs no secrets.
- **Accepted local risk:** like the other services (docs/adr/0005), the Redis passwords are visible in the container environment to anyone who can use the local Docker daemon.
- **Licence (unverified, check before a production decision):** Redis 8 is offered under a choice of licences, including AGPLv3, unlike the BSD-licensed Redis 7.2 and earlier. Valkey, a BSD-licensed fork, speaks the same protocol and ACL syntax and is expected to be a drop-in replacement. The decision for deployed environments is made with hosting.
- No TLS locally: Redis binds to 127.0.0.1 and lives on the Compose network. Deployed environments need TLS and are decided with hosting.
- **Durability:** with `appendfsync everysec` a crash can lose up to about one second of writes; a logout or revocation lost that way would leave a session alive after the restart. Acceptable locally; deployed environments decide between `appendfsync always` and replication with hosting.
- The healthcheck uses `admin`; a dedicated ping-only user is not worth another secret locally.
