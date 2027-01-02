// Application layer: the audit use cases and the ports they need. No HTTP, SQL or broker here.
import {
  PAGE_SIZE,
  positionOf,
  type AuditRecord,
  type RecordPosition,
} from '../domain/audit-record.ts';

/** An event to record, as the consumer received and parsed it: a record but for its recording time. */
export type ReceivedFact = Omit<AuditRecord, 'recordedAt'>;

/**
 * Nothing changes unless the fact is recorded. `id-taken`: the record of this event id has another
 * type, so it is another event, and this one is missing from the records.
 */
export type AppendOutcome = 'recorded' | 'duplicate' | 'id-taken';

/**
 * Port: appends to one tenant's audit records, inside the transaction of the event being consumed
 * (its inbox row is part of it). Never changes or removes a record.
 */
export interface AuditAppender {
  append(fact: ReceivedFact): Promise<AppendOutcome>;
}

export interface RecordPage {
  readonly records: readonly AuditRecord[];
  /** Where the next (older) page starts; undefined when this one is the last. */
  readonly next: RecordPosition | undefined;
}

/** Port: reads a tenant's audit records, newest first by when they happened (`isOlder`). */
export interface AuditReader {
  /** Up to `limit` records older than `before` (all records when undefined), newest first. */
  read(
    tenantId: string,
    query: { readonly limit: number; readonly before: RecordPosition | undefined },
  ): Promise<readonly AuditRecord[]>;
}

export class PageSizeError extends Error {
  constructor(limit: number) {
    super(`A page holds 1 to ${String(PAGE_SIZE.max)} records, not ${String(limit)}.`);
    this.name = 'PageSizeError';
  }
}

export interface AuditUseCases {
  /** Records a consumed event; a redelivered one is recorded once. */
  record(appender: AuditAppender, fact: ReceivedFact): Promise<AppendOutcome>;
  /** A page of the tenant's records, newest first. */
  listRecords(
    tenantId: string,
    query: { readonly limit?: number; readonly before?: RecordPosition },
  ): Promise<RecordPage>;
}

export function auditUseCases({ reader }: { readonly reader: AuditReader }): AuditUseCases {
  return {
    record: (appender, fact) => appender.append(fact),
    async listRecords(tenantId, query) {
      const limit = query.limit ?? PAGE_SIZE.default;
      if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_SIZE.max) {
        throw new PageSizeError(limit);
      }
      // One more than asked for tells whether an older page exists, without counting.
      const found = await reader.read(tenantId, { limit: limit + 1, before: query.before });
      const records = found.slice(0, limit);
      const last = records.at(-1);
      return {
        records,
        next: found.length > limit && last !== undefined ? positionOf(last) : undefined,
      };
    },
  };
}
