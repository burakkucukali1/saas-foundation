# 0004. Phase 1 architecture baseline

- Status: Accepted
- Date: 2026-12-15
- Amended by: docs/adr/0008 (Redis), docs/adr/0009 (authentication, web app backend-for-frontend), docs/adr/0010 (tenancy and row-level security), docs/adr/0012 (messaging)

## Context

The approved Phase 1 plan fixes the main architecture choices. This ADR records them in one place; each is detailed in its own ADR in the stage that implements it.

## Decision

- **Bounded contexts:** Identity (Keycloak), Tenancy, Access (authorization), Entitlement & metering, Audit, Notification, later Billing; plus the Web app with a BFF. Tenancy and Access are separate services from day one; Access is the boundary the Phase 2 RBAC service grows from.
- **Backend:** Node.js, TypeScript strict, Express, REST with OpenAPI generated from Zod; Clean Architecture per service.
- **Data:** PostgreSQL, database per service, plain SQL with forward-only migrations (node-pg-migrate), no ORM.
- **Messaging:** RabbitMQ; transactional outbox, idempotent consumers (inbox), retry and dead-letter queues. Events are past-tense facts.
- **Identity:** Keycloak for authentication only, one realm per environment. The web uses a BFF: OIDC code flow with PKCE on the server, tokens never in the browser, `__Host-` session cookie. Services validate JWTs themselves.
- **Multi-tenancy:** pool and silo placement recorded in a tenant registry; many-to-many membership. The active tenant is selected by a URL path slug, and every service checks membership server-side. Row-level security with `FORCE`, a runtime role that is neither owner nor `BYPASSRLS`, and `SET LOCAL` per transaction.
- **Authorization:** permissions in code, roles as data, assignments with scope; deny by default.
- **Frontend:** Next.js App Router, TanStack Query, next-intl (default locale `en`), Zod; shadcn/ui-style components on Tailwind v4, themed only through one design-token file.
- **Observability:** Pino, OpenTelemetry, Prometheus, Loki, Tempo, Grafana. Error tracking is deferred behind an `ErrorReporter` adapter.
- **CI:** GitHub Actions; images are built and scanned but not pushed in Phase 1.

## Consequences

- Each stage adds a focused ADR for its part.
- Compatibility notes found during planning are tracked in the stages that use the libraries: Next.js 16 `proxy.ts`, next-intl with `cacheComponents` (off initially), TanStack Query with a per-request client on the server, OpenAPI generation from Zod 4.
