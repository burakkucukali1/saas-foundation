# @workspace/authz

The services' side of authorization: every operation asks the access service whether the caller holds its permission in the tenant of the path, through a short-lived cache that the access service's events invalidate. The decision and its reasons are in [ADR 0013](../../docs/adr/0013-access-and-authorization.md).

## Guard the operations

Every operation names a permission of the catalog (`@workspace/contracts`) and lives under `/tenants/:tenantId`. `resource` narrows the check to one resource, whose id is a path parameter.

```ts
{
  operationId: 'getNote',
  method: 'get',
  path: '/tenants/:tenantId/notes/:noteId',
  permission: 'sample.notes.read',
  resource: { type: 'note', param: 'noteId' },
  // ...
}
```

Register the operations behind `requireAuthentication`:

```ts
app.use(requireAuthentication(verifier, logger));
registerOperations(app, operations, handlers, {
  authorize: authorizeOperations(accessClient, logger),
});
```

- At registration, an operation without a permission, with a permission outside the catalog or without `:tenantId` throws: the service does not start.
- Per request, after parsing and before the handler: 403 when the access service denies, 503 when it gives no answer within 2 seconds (fail closed). The caller's token is forwarded to it.

## Cache and invalidation

```ts
const accessClient = createAccessClient({ baseUrl: config.ACCESS_URL });
const invalidation = startDecisionCacheInvalidation({
  client: accessClient,
  service: SERVICE_NAME, // its broker user
  broker: { url: config.RABBITMQ_URL },
  logger,
});
// on shutdown
await invalidation.stop();
```

- Decisions, allowed and denied, are cached for 30 seconds (`cacheTtlMs`), at most 10 000 (`maxEntries`).
- `access.assignments.changed.v1` forgets one subject's decisions in a tenant; `access.role.changed.v1` forgets the tenant's. Only events published by the `access` broker user count. Version 2 of both (docs/adr/0036, docs/adr/0061) is for the audit trail; the cache does not bind it.
- Each instance listens on its own exclusive queue, `<service>.decision-cache.<uuid>`, and forgets everything whenever it (re)connects. Without the broker the service still serves; decisions then only expire.

## Tests

- `pnpm --filter @workspace/authz test`: the client, the guard and the event handling, with fakes.
- `pnpm --filter @workspace/authz test:integration`: invalidation within 5 seconds against RabbitMQ, for two instances, and a spoofed publisher ignored.
