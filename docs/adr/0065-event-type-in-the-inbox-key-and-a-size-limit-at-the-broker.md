# 0065. Key the inbox on the event type too, and limit message size at the broker

- Status: Accepted
- Date: 2027-01-02
- Amends: [0012](0012-messaging-outbox-inbox-and-dead-letters.md) (the inbox key; the size limit), [0020](0020-audit-records.md) (an id taken by another event)

## Context

Two points were open in the messaging foundation.

- The inbox knew a message by its tenant, consumer and id. Every service may read every event, so a compromised one could publish an event of its own with the id of another service's event. If it arrived first, the consumer skipped the genuine event as a duplicate.
- Only the consumers limited the size of a message. The broker took up to its own limit of 16 MiB and stored it in every bound queue first.

## Decision

**The event type is part of the inbox key**: `(tenant_id, consumer, message_id, event_type)`. The consumer checks that the broker-validated publisher owns the type, so no service can write another's key.

- A new migration, the same file in every service, adds the column and replaces the key. Rows from before have the type `''`. Such a row counts as a duplicate for every type, so nothing handled before is handled again. Their real types are not known and are not guessed.
- The default `''` stays, because an instance of the version before does not name the column.
- Payment webhooks have the type `webhook`: their consumer names the one provider they come from, whose ids are unique.

**The audit records keep their key** `(tenant_id, event_id)`. An event whose id the records already have under another type goes to the dead-letter queue, with its alert, instead of being skipped. Recording both would need the type in the order and the cursor of every page too, for something only a compromised service causes.

**The broker refuses a message over 73,728 bytes** (72 KiB, `MAX_MESSAGE_BYTES`), in `infra/rabbitmq/rabbitmq.conf`.

- The limit is the consumers' own, so the broker refuses nothing that a consumer would take. A test compares the two numbers.
- The broker closes the channel of whoever sends more. An event like that would stop its service's outbox for good, so the relay parks it first, as it does other rows the broker would refuse. `enqueueEvent` never writes one.
- The consumers' check stays, for a broker that runs without the setting.

Rejected: refusing a duplicate whose type differs (the genuine event would end in the dead letters, where the key handles it); the limit in `provision.sh` (a setting made at run time is gone after a restart).

## Consequences

- **Upgrading.** Migrate a service, then replace all its instances. While both versions run:
  - an event that both handle, at the same time or the old one after the new one, is handled twice, because neither sees the other's key. The foundation's handlers stand that: they compare versions or write under the event's own key;
  - the old gap stays: what an old instance handles has no type, so it still hides another event with the same id.

  Stopping the old instances first rules out both; events wait in their queues.

- The migration locks the inbox while it builds the key. With a very large table, stop the service's instances first: a handler that waits for the lock fails after 30 seconds, and after five attempts, some two and a half minutes, its event goes to the dead letters.
- A broker outside this repository needs the same setting. Without it everything works as before, and the consumers' check is the only limit.
- A product that raises `MAX_PAYLOAD_BYTES` raises the broker's limit first, and restarts the broker.
- Two limits stay open: a parked row raises no alert, only an error in the log, and a compromised service can still fill the queues with many messages below the limit.
- Tests, all against a real PostgreSQL and RabbitMQ: an event handled although its id was taken, rows from before the migration, the limit at the broker to the byte, a parked row, and the consumer's check on a broker without the setting.
