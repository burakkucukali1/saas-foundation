---
paths:
  - 'services/**'
  - 'packages/**'
  - 'apps/**'
  - 'examples/**'
---

# Architecture rules

- Clean Architecture per service: `domain` ← `application` ← `infrastructure` / `presentation`. Dependencies point inward only.
- Database per service. A service never reads another service's database: use its API, its events, or a local read model.
- Events are past-tense facts (`tenancy.tenant.provisioned.v1`); commands are requests. Publish through the transactional outbox; consume idempotently through the inbox.
- Make eventual consistency explicit. Use a Saga only for a real multi-service workflow (tenant provisioning).
- Authorization: permissions are defined in code, roles are data, assignments carry a scope. Deny by default.
- Tenant isolation is enforced in every layer, including PostgreSQL row-level security.
- Foundation core must not depend on `examples/`; the sample app must stay deletable (docs/adr/0003).
- Record new architecture decisions as ADRs.
