# 0012. Messaging: transactional outbox, idempotent consumers, retries and dead-letter queues

- Status: Accepted
- Date: 2026-12-16
- Amended by: docs/adr/0017 (the dead-letter alert)

## Context

docs/adr/0004 fixes RabbitMQ, a transactional outbox, idempotent consumers (inbox), retry and dead-letter queues, and events as past-tense facts. docs/adr/0005 deferred the per-service broker users to this stage. Stage 6 must show these properties:

- a rolled-back transaction publishes nothing;
- an event committed while the broker is down is delivered after it recovers;
- a duplicate delivery is processed once;
- a poison message lands in the dead-letter queue after N attempts;
- `tenantId` and `correlationId` appear in the consumer's logs and trace.

Two findings shaped the design. Both were checked against RabbitMQ 4.4.1, the pinned image:

- RabbitMQ 4 does not count a `basic.nack` with requeue towards a quorum queue's delivery limit. A probe redelivered one nacked message more than 1000 times in three seconds without dead-lettering it. The broker's delivery limit cannot count retries.
- Running a `rabbitmqctl` command as root in the container before the server has written its Erlang cookie creates the cookie with the wrong owner, and the server then fails to start. Test containers therefore wait for `Server startup complete` before provisioning.

## Decision

### Envelope and naming

- Every event is a JSON envelope `{ id, type, tenantId, correlationId, occurredAt, payload }`, validated with Zod on both sides. Unknown fields are refused.
- `type` is `<service>.<entity>.<fact>.v<N>`, such as `tenancy.tenant.provisioned.v1`. It is also the routing key.
- Every event belongs to one tenant. Its consumer handles it inside that tenant's transaction. Events without a tenant (platform-wide facts) are out of scope; they would need a new envelope version, decided when the first one appears.
- The payload carries ids and facts, at most 64 KiB, never secrets. Numbers that JSON writes with an exponent (`1e+21`, `1e-7`) are refused: jsonb prints every digit of them, which could break the outbox's size CHECK (twice the limit) with a database error instead of `EventRuleError`.
- A payload changes only compatibly. Anything else is a new version, published next to the old one.
- Payload schemas live with the publisher (`application/events.ts` in the template, parsed before the event is written). A consumer copies the schema it relies on into its handler. A shared contracts package comes when a second service consumes a type and the copies would start to drift. Stage 7 added `@workspace/contracts` for the access service's events, which every service consumes (docs/adr/0013).
- One kind of consumer skips the inbox: the decision cache's invalidation (docs/adr/0013). It only forgets cached decisions, which is harmless twice, so it reads an exclusive per-instance queue without acknowledgements, retries or dead letters. A lost message is bounded by the cache's time to live.
- `correlationId` is the request id (`x-request-id`) of the request that caused the event, or of the event that caused it.

### Broker topology and users

- One durable topic exchange, `events`. It is declared by provisioning (`infra/rabbitmq/definitions.json`), never by services.
- Every service has a broker user named after it, created by `infra/rabbitmq/provision.sh`. The script runs after every `pnpm infra:up`, with `pnpm infra:provision`, and in tests. The user has no tags and these permissions:
  - **configure** `^<s>\..*$`: declare and delete only its own exchanges and queues.
  - **write** `^(events|<s>\..*)$` and **read** the same: publish to `events`, bind to it, and consume only its own queues.
  - **topic permission** on `events`, write `^<s>\.`: publish only its own event types.
  - `amq.default` is not granted, so no service can put a message straight into another service's queue.
- The topic permission does not cover every route into `events`. A service may bind one of its own exchanges to `events` (it may write to `events` and read its own exchanges), and a message published there keeps any routing key. Alternate and dead-letter exchanges allow the same. So consumers do not trust the routing key or the type alone:
  - the relay publishes with `user_id` set to the service, and RabbitMQ refuses a `user_id` that differs from the connection's user;
  - the consumer takes the publisher from `user_id` and dead-letters (`untrusted-publisher`) an event whose type does not start with it, including a message without `user_id`;
  - its own retries are republished under its own user, with the original publisher in `x-publisher` (empty when unknown, so a replay from the dead-letter queue is not trusted either). The `x-attempt` and `x-publisher` headers are trusted only on messages under the service's own `user_id`;
  - `assertBrokerUser` makes the relay and every consumer refuse a broker URL whose user is not the service.
  - Dead-lettering keeps `user_id`: another service could bind a queue of its own to `events`, hold genuine events there and let them expire back into `events`, to replay them later. The broker records every dead-lettering in `x-death`, which nobody but the broker can add to a message of another publisher, so the consumer dead-letters (`foreign-dead-letter`) a message that a queue not named `<service>.` dead-lettered. Verified: without this check, the replayed copy passes the publisher check.
  - No other service can route into `<service>.direct`: publishing, an exchange-to-exchange binding, a dead-letter exchange and an alternate exchange all need write on it, and the broker refuses them with 403 (tested).
- Passwords go to `rabbitmqctl` through standard input, never as arguments. `change_password` reads standard input too: not documented, but verified on 4.4.1 by `infra:test` and the broker tests.
- Per consumer, quorum queues and a direct exchange of the service:
  - `<s>.<consumer>`: the main queue, bound to `events` by event type.
  - `<s>.<consumer>.retry`: holds a message for the retry delay (`x-message-ttl`), then dead-letters it back to the main queue.
  - `<s>.<consumer>.dlq`: poison messages.
  - `<s>.direct`: routes between the three queues.
- Dead-lettering is at least once (`x-dead-letter-strategy: at-least-once` with `x-overflow: reject-publish`, as the RabbitMQ docs require).
- The main queue keeps a delivery limit of 20. It catches a message whose processing crashes the consumer before it can decide.

### Outbox (publishing)

- `enqueueEvent(client, event)` writes a row to `outbox` with the client of the tenant transaction that makes the change. A rollback removes the event with the change. The row also stores the W3C trace context of the request.
- The outbox's row-level security:
  - a tenant transaction may only insert rows of its own tenant, and cannot read, change or delete them;
  - the relay reads, locks and deletes rows of all tenants only in a transaction that sets `app.outbox_relay` to `on`. That setting is trusted like `app.tenant_id`: only the service's own code sets it, with parameters;
  - only the relay may update a row (to park it); `SELECT ... FOR UPDATE` needs that policy too.
- The relay (`startOutboxRelay`) runs in the service process. It polls every second and takes a batch of up to 100 rows with `FOR UPDATE SKIP LOCKED`. It publishes the whole batch at once on its confirm channel, awaits the confirms together (10-second timeout), and deletes the confirmed rows in the same transaction. Rows confirmed before a failure are deleted too. Awaiting the confirms together keeps the transaction open for about one confirm timeout, well below the app role's 60-second idle-in-transaction timeout. The relay refuses a confirm timeout over 30 seconds.
- A row that can never be published is parked, not retried: a malformed row, or a type of another service or (since docs/adr/0065) a message over the size limit, which the broker would refuse. The relay sets `parked_at`, logs an error with the tenant and message id, and skips the row from then on, so one bad row does not block the outbox. Parked rows stay for inspection.
- `enqueueEvent` writes the tenant id in lower case, the form in which PostgreSQL returns uuids and consumers compare them.
- The relay retries with backoff while the broker or the database is down. The service itself keeps serving: events wait in the outbox, so broker health is not part of readiness.
- Delivery is at least once. A row published but not yet deleted is published again. Order follows the time of occurrence but is not guaranteed; consumers must not rely on it.

### Inbox (consuming)

- `startConsumer` handles each delivery in one `withTenantTransaction` for the envelope's tenant. The first statement inserts `(tenant_id, consumer, message_id)` into `inbox` with `ON CONFLICT DO NOTHING`. If the row already exists, the event is a duplicate: it is acknowledged without running the handler. Otherwise the handler runs in the same transaction, so its work and the inbox row commit or roll back together.
- The message is acknowledged only after one of these:
  - the transaction committed;
  - the message was republished to the retry queue with an incremented `x-attempt` header, and confirmed;
  - it was published to the dead-letter queue with `x-dead-letter-reason` and the error's class (`x-error-name`, never its message), and confirmed.

  A crash at any point leads to a redelivery, never to a lost event.

- Failures go to the dead-letter queue at once when retrying cannot help: a message that is too large, one dead-lettered by another service's queue, an invalid envelope, an untrusted publisher, no handler, a payload that does not match the handler's schema, or a `PermanentEventError`. Any other failure is retried until `maxAttempts` (default 5, with a fixed delay of 5 seconds) and then dead-lettered.
- The tenant comes from the envelope. That is acceptable because only the broker's authenticated service users can publish, each only its own event types, and the consumer checks the publisher (above). The handler's writes are still under row-level security for that tenant. The consumer does not check that the tenant exists or is active; that is the publisher's job until tenancy publishes its lifecycle events (Stage 8). **Since Stage 8:** tenant-data services serve only tenants whose placement they learned from `tenancy.tenant.provisioned.v1` (docs/adr/0015). Their consumers and the platform services still do not check.
- Deduplication is per tenant: the inbox key is `(tenant_id, consumer, message_id)`, so the same id under another tenant is a different event. **Since docs/adr/0065** the key includes the event type too. The handler sees only its tenant's rows.
- A message over 72 KiB (the payload limit plus room for the envelope) is dead-lettered (`too-large`) before it is parsed, with an empty body and its size in `x-original-bytes`, so a flood of large messages does not fill the dead-letter queue. The broker's own `max_message_size` is left at its default. **Since docs/adr/0065** the broker refuses such a message itself; the consumer's check stays.
- `withTransaction` (`@workspace/db`) throws `TransactionRolledBackError` when PostgreSQL answers `COMMIT` with `ROLLBACK`: a handler that catches a failed statement and returns would otherwise have its event acknowledged and its work lost.
- The prefetch is 4 by default, so a consumer holds at most four pool connections at once; the pool must allow for that next to the HTTP traffic.
- Every consumer log line carries `tenantId`, `correlationId`, `messageId`, `eventType`, `consumer` and `attempt`.
- The trace: the request writes the event and its trace context; the relay creates a `publish <type>` producer span as a child of that context; the consumer creates a `process <type>` consumer span as a child of the publish span. One trace runs from the request to every consumer. The spans carry `app.tenant_id` and `messaging.message.conversation_id`.

### Service template

- The template carries `migrations/1766200000000_create-messaging.sql` (outbox and inbox), which every service keeps unchanged. **Since docs/adr/0065** `1767900000000_add-inbox-event-type.sql` belongs to it. The messaging package's own tests run that same file.
- It also gets `RABBITMQ_URL` and the relay in `main.ts`.
- The sample publishes `sample.note.created.v1`. The event is part of `NoteRepository.add` in the note's transaction, built by the use case (`application/events.ts`).
- The template has no consumer: no example would be honest without a second service. The package tests and its README cover consumers.

### Library

- amqplib 2.4.4: the established AMQP 0-9-1 client, now with its own types.
- Its built-in reconnection is not used. The relay and each consumer own one connection and one confirm channel, and on loss they reconnect, re-declare the topology and resume in one place.
- The heartbeat is 15 seconds, set through the URL.

## Consequences

- **Verified by tests against real PostgreSQL and RabbitMQ** (`packages/messaging/test-integration`):
  - a rollback publishes nothing;
  - the outbox's row-level security holds;
  - an event committed while a TCP proxy keeps the broker away is published and consumed after it returns, and the relay and the consumer reconnect by themselves;
  - a duplicate is handled once;
  - a failing handler is tried three times and then dead-lettered with its headers, and the inbox and handler rows are rolled back;
  - permanent failures are dead-lettered at once;
  - a transient failure is retried and succeeds;
  - the logs and spans carry tenant and correlation, in one trace;
  - the broker permissions hold: other types, other queues, the default exchange and changes to `events` are refused with 403, and a forged `user_id` with 406;
  - an event without `user_id`, or routed into `events` by another service through an exchange-to-exchange binding, is dead-lettered as `untrusted-publisher`, and an event of a removed handler as `no-handler`;
  - a row of another service's type is parked while its neighbours are published;
  - three relays at once publish each of 30 events exactly once, and a relay skips a row another relay has locked instead of waiting;
  - an event of another service counts its attempts from 1 whatever headers it carries, and a genuine event replayed through another service's queue is dead-lettered as `foreign-dead-letter`;
  - a message over the size limit is dead-lettered without its body;
  - a tenant cannot see or write another tenant's inbox rows, and the relay's setting cannot insert outbox rows;
  - a malformed row is parked like a foreign one, and parked rows stay out of later batches;
  - a failing event's logs and spans carry tenant and correlation too.

  The tests were checked to fail when deduplication, attempt counting, trace propagation, outbox deletion, the topic permissions, the publisher check or the replay check were broken on purpose.

- The sample's image test publishes a real `note.created` event through the outbox and checks its correlation id. `infra:test` checks the local users, permissions and exchange.
- **Deferred:**
  - **Inbox retention.** Rows are kept forever; a pruning job is needed before volumes grow, with an index on `processed_at` for it.
  - **Removed bindings.** An event type no longer handled stays bound until someone removes the binding; its messages go to the dead-letter queue (`no-handler`).
  - **Dead-letter queues.** Nothing replays them or alerts on them yet (Stage 10: metrics and alerts). They have no length limit, and any service can send refused messages into another service's dead-letter queue through `events`; each costs a parse, an error log line and a dead letter. Alerts on dead-letter queue size and a broker `max_message_size` near the consumers' limit come with Stage 10. **Stage 10:** the alert "Dead letters waiting" and the dead-letter panel are provisioned (docs/adr/0017); `max_message_size` came with docs/adr/0065.
  - **Retry delay.** It is fixed per queue: queue arguments cannot change once declared, so a new delay needs a new consumer name or a broker policy.
  - **`tenancy`.** It has no outbox yet; it gets the messaging migration when it first publishes (Stage 8). **Done in Stage 8:** tenancy has the same messaging migration; its provisioning CLI relays the outbox (docs/adr/0015).
- **Accepted:**
  - Topic read permission is `.*`: a service may bind its queues to any event type. Events are facts meant to be shared; confidential data stays out of payloads.
  - The service list is written out three times: in both provisioning scripts and in compose. `pnpm verify` checks that they agree (`tooling/scripts/test/compose.test.ts`).
  - The `app.outbox_relay` setting opens all tenants' outbox rows to any code of the service that sets it, in the same way that `app.tenant_id` trusts the service's code.
  - The outbox tables live in the service's `public` schema next to its own tables.
