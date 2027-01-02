import { z } from 'zod';

// The event envelope (docs/adr/0012): the JSON body of every message on the `events` exchange. The
// envelope is the same for every event; the payload is the event's own contract, versioned in its type.

/**
 * `<publisher service>.<entity>.<past-tense fact>.v<version>`, such as `tenancy.tenant.provisioned.v1`.
 * The first segment is the publishing service: the broker lets a service publish only its own types
 * (topic permissions, infra/rabbitmq/provision.sh). The type is also the routing key.
 */
export const EVENT_TYPE = /^[a-z][a-z0-9]{1,29}(\.[a-z][a-z0-9-]{0,62}){2,}\.v[1-9][0-9]{0,5}$/;

/** Same rule as request ids in @workspace/http, which become the correlation id of their events. */
export const CORRELATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** Payloads larger than this are refused: an event carries ids and facts, not documents. */
export const MAX_PAYLOAD_BYTES = 64 * 1024;

/**
 * Largest message: the payload limit plus room for the envelope. The broker refuses a larger one
 * (max_message_size in infra/rabbitmq/rabbitmq.conf), the relay parks it, and a consumer
 * dead-letters it, in case a broker runs without the setting (docs/adr/0065).
 */
export const MAX_MESSAGE_BYTES = MAX_PAYLOAD_BYTES + 8 * 1024;

export const eventEnvelopeSchema = z.strictObject({
  /** Unique per event; consumers deduplicate on it (inbox). */
  id: z.uuid(),
  type: z.string().regex(EVENT_TYPE),
  /** Every event belongs to one tenant; consumers handle it inside that tenant's transaction. */
  tenantId: z.uuid(),
  /** Ties the event to the request (or event) that caused it; logged by every consumer. */
  correlationId: z.string().regex(CORRELATION_ID),
  occurredAt: z.iso.datetime({ offset: true }),
  payload: z.unknown(),
});

export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;

/** An event with its payload parsed by the handler's schema. */
export type ReceivedEvent<P> = Omit<EventEnvelope, 'payload'> & { readonly payload: P };

export class EventEnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EventEnvelopeError';
  }
}

/** Parses a message body. Throws EventEnvelopeError for anything that is not a valid envelope. */
export function parseEnvelope(body: Buffer): EventEnvelope {
  let json: unknown;
  try {
    json = JSON.parse(body.toString('utf8'));
  } catch {
    throw new EventEnvelopeError('The message body is not JSON.');
  }
  const result = eventEnvelopeSchema.safeParse(json);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new EventEnvelopeError(`Invalid event envelope (${fields.join(', ')}).`);
  }
  return result.data;
}
