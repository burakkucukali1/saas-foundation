// An audit record: a fact one of the foundation's services published, as the audit service received
// it (docs/adr/0020). Records are only ever added: nothing here changes or removes one.

export interface AuditRecord {
  /** The event's id: a tenant's record of an event is unique. */
  readonly id: string;
  /** The event type, such as `access.role.changed.v1`. */
  readonly type: string;
  /** The subject (user) the event is about, when it names one. */
  readonly subject: string | undefined;
  readonly correlationId: string;
  /** When the publisher says it happened; the order of a tenant's records. */
  readonly occurredAt: Date;
  /** When the audit service recorded it. */
  readonly recordedAt: Date;
  /** The event's payload, as its contract version parsed it. */
  readonly payload: Readonly<Record<string, unknown>>;
}

/** Where a page of records starts: after (older than) this record. */
export interface RecordPosition {
  readonly occurredAt: Date;
  readonly id: string;
}

export const PAGE_SIZE = { default: 50, max: 100 } as const;

/**
 * The service that published an event: the first segment of its type. The consumer accepts an event
 * only from the broker user of that name (docs/adr/0012), so the segment can be trusted.
 */
export function sourceOf(type: string): string {
  const [source = ''] = type.split('.', 1);
  return source;
}

/**
 * Newest first: by the time the event happened, then by its id, so the order never depends on which
 * event was handled first (docs/adr/0063). This is the order the PostgreSQL adapter reads in (its
 * index, with uuids compared as lowercase hex, as stored); other adapters must keep it.
 */
export function isOlder(record: RecordPosition, than: RecordPosition): boolean {
  const difference = record.occurredAt.getTime() - than.occurredAt.getTime();
  return difference < 0 || (difference === 0 && record.id < than.id);
}

export function positionOf(record: AuditRecord): RecordPosition {
  return { occurredAt: record.occurredAt, id: record.id };
}
