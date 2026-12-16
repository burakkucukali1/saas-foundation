import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { CORRELATION_ID, EVENT_TYPE, MAX_PAYLOAD_BYTES, type EventEnvelope } from './envelope.ts';
import { captureTraceContext } from './tracing.ts';

// Transactional outbox (docs/adr/0012): an event is a row written in the same transaction as the
// change it reports, so it exists exactly when the change was committed. The relay (relay.ts)
// publishes committed rows and deletes them. Tables: the service's messaging migration (template).

export interface NewEvent {
  readonly type: string;
  /** Must be the tenant of the transaction: the outbox's row-level security refuses any other. */
  readonly tenantId: string;
  readonly correlationId: string;
  /** JSON data: ids and facts. Never secrets; personal data only where the consumer needs it. */
  readonly payload: unknown;
  /** Defaults to a new UUID. */
  readonly id?: string;
  /** Defaults to now. */
  readonly occurredAt?: Date;
}

export class EventRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EventRuleError';
  }
}

/**
 * Numbers that JSON writes with an exponent (1e+21, 1e-7) are refused: jsonb stores them as numeric
 * and prints every digit, so a few bytes could become hundreds and break the outbox's size CHECK.
 * Without them, jsonb text stays below twice the JSON text (it only adds spaces after : and ,).
 */
function noExponent(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && /e/i.test(String(value))) {
    throw new EventRuleError('The event payload has a number that needs exponent notation.');
  }
  return value;
}

function serializePayload(payload: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(payload, noExponent);
  } catch (error) {
    if (error instanceof EventRuleError) throw error;
    json = undefined;
  }
  if (json === undefined) throw new EventRuleError('The event payload is not JSON data.');
  if (Buffer.byteLength(json, 'utf8') > MAX_PAYLOAD_BYTES) {
    throw new EventRuleError(
      `The event payload is larger than ${String(MAX_PAYLOAD_BYTES)} bytes.`,
    );
  }
  return json;
}

/**
 * Writes an event to the outbox. Call it with the client of the tenant transaction that makes the
 * change (withTenantTransaction), never on its own: a rollback then removes the event too.
 */
export async function enqueueEvent(client: pg.ClientBase, event: NewEvent): Promise<EventEnvelope> {
  if (!EVENT_TYPE.test(event.type)) throw new EventRuleError(`Invalid event type: ${event.type}`);
  if (!CORRELATION_ID.test(event.correlationId)) {
    throw new EventRuleError('Invalid correlation id.');
  }
  const payload = serializePayload(event.payload);
  const envelope: EventEnvelope = {
    id: event.id ?? randomUUID(),
    type: event.type,
    // Lower case, as PostgreSQL returns uuids. The returned envelope deep-equals the published one;
    // the published JSON text may differ, since jsonb reorders object keys.
    tenantId: event.tenantId.toLowerCase(),
    correlationId: event.correlationId,
    occurredAt: (event.occurredAt ?? new Date()).toISOString(),
    payload: JSON.parse(payload) as unknown,
  };
  await client.query(
    `INSERT INTO outbox (tenant_id, id, type, payload, correlation_id, trace_context, occurred_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7)`,
    [
      envelope.tenantId,
      envelope.id,
      envelope.type,
      payload,
      envelope.correlationId,
      JSON.stringify(captureTraceContext()),
      envelope.occurredAt,
    ],
  );
  return envelope;
}
