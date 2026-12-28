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
}

/**
 * Records the message in the inbox, in the caller's tenant transaction: true the first time, false
 * when it was handled already. The row rolls back with the handler's work if the transaction fails.
 */
export async function recordInInbox(client: pg.PoolClient, entry: InboxEntry): Promise<boolean> {
  const { rowCount } = await client.query(
    `INSERT INTO inbox (tenant_id, consumer, message_id) VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [entry.tenantId, entry.consumer, entry.messageId],
  );
  return rowCount === 1;
}
