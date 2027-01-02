# @workspace/messaging

Events over RabbitMQ with a transactional outbox, idempotent consumers, retries and dead-letter queues. The decision and its reasons are in [ADR 0012](../../docs/adr/0012-messaging-outbox-inbox-and-dead-letters.md).

A service needs:

- the two messaging migrations of the service template (`1766200000000_create-messaging.sql` and `1767900000000_add-inbox-event-type.sql`: the `outbox` and `inbox` tables);
- its broker user from `infra/rabbitmq/provision.sh`, passed in as `RABBITMQ_URL`.

## Publish

Write the event in the transaction of the change; the relay publishes it after the commit.

```ts
await withTenantTransaction(pool, tenantId, async (client) => {
  await client.query('INSERT INTO ...', [...]);
  await enqueueEvent(client, {
    type: 'tenancy.tenant.provisioned.v1', // <your service>.<entity>.<fact>.v<N>
    tenantId,
    correlationId, // the request id
    payload: { tenantId },
  });
});

// In main.ts, once per process:
const relay = startOutboxRelay({ pool, broker: { url: config.RABBITMQ_URL }, logger });
// On shutdown: await relay.stop();
```

## Consume

```ts
const consumer = startConsumer({
  pool,
  broker: { url: config.RABBITMQ_URL },
  logger,
  service: 'access', // queues access.<name>, access.<name>.retry, access.<name>.dlq
  name: 'tenant-setup',
  handlers: {
    'tenancy.tenant.provisioned.v1': eventHandler(
      z.object({ tenantId: z.uuid() }),
      async (event, { client, logger }) => {
        // `client` is the event tenant's transaction; the inbox row is part of it.
        await client.query('INSERT INTO ...', [...]);
        logger.info('tenant set up'); // carries tenantId and correlationId
      },
    ),
  },
});
// On shutdown: await consumer.stop();
```

- The database effects of an event commit once per consumer: the inbox row commits with them, and a duplicate finds its id and type there. The handler itself may run more than once: after a failure, or when a crash comes between the commit and the acknowledgement.
- A handler failure is retried after `retryDelayMs`, up to `maxAttempts` (5) in all, then goes to the dead-letter queue.
- These go to the dead-letter queue at once: an invalid envelope, a type without a handler, a payload that does not match the schema, a `PermanentEventError`, an event whose type does not start with the name of its publisher, and a message that a queue of another service dead-lettered (a replay). The broker refuses a message over the size limit (`infra/rabbitmq/rabbitmq.conf`); one that arrives anyway is dead-lettered without its body. The publisher is the broker-validated `user_id` of the message, so the broker URL must use the service's own user.
- A handler must rethrow database errors: when it catches one and returns, the commit fails (`TransactionRolledBackError`) and the event is retried.
- Handlers must not call other systems that cannot be undone. A retry runs the handler again, and only the database transaction rolls back. Record such calls in the outbox instead, or make them idempotent.
- Do not rely on the order of events.
