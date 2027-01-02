// The inbox (docs/adr/0012): the ids of the messages each consumer has handled, written in the
// transaction of the handler, so a message delivered twice is handled once. Two users: the broker
// consumer (consumer.ts), and a service that receives messages another way, such as a payment
// provider's webhooks (docs/adr/0037).
import type pg from 'pg';

export interface InboxEntry {
  readonly tenantId: string;
  /** The consumer's name within the service, at most 100 characters. */
  readonly consumer: string;
  /** The message's id: a UUID (derive one for an id of another form). */
  readonly messageId: string;
  /** What kind of message it is, never empty: the same id under another type is another message. */
  readonly eventType: string;
}

/**
 * Records the message in the inbox, in the caller's tenant transaction: true the first time, false
 * when it was handled already. The row rolls back with the handler's work if the transaction fails.
 *
 * A row without a type is from before types were kept: it counts for every type (docs/adr/0065).
 */
export async function recordInInbox(client: pg.ClientBase, entry: InboxEntry): Promise<boolean> {
  if (entry.eventType === '') throw new Error('An inbox entry needs an event type.');
  const { rowCount } = await client.query(
    `INSERT INTO inbox (tenant_id, consumer, message_id, event_type)
     SELECT $1::uuid, $2::text, $3::uuid, $4::text
      WHERE NOT EXISTS (
        SELECT 1 FROM inbox
         WHERE tenant_id = $1 AND consumer = $2 AND message_id = $3 AND event_type = '')
     ON CONFLICT DO NOTHING`,
    [entry.tenantId, entry.consumer, entry.messageId, entry.eventType],
  );
  return rowCount === 1;
}
