// Infrastructure layer: adapters for the audit ports. SQL with parameters only. Every query runs in a
// tenant transaction (docs/adr/0010): row-level security limits it to that tenant even if a query
// forgot its tenant filter. The filters stay as a second line of defence and so that the index led
// by tenant_id is used. Audit records are control-plane data: one database (docs/adr/0020).
import { withTenantTransaction } from '@workspace/db';
import type pg from 'pg';
import type { AuditAppender, AuditReader } from '../application/audit.ts';
import type { AuditRecord } from '../domain/audit-record.ts';

interface RecordRow {
  readonly event_id: string;
  readonly event_type: string;
  readonly subject: string | null;
  readonly correlation_id: string;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
  readonly payload: Readonly<Record<string, unknown>>;
}

function toRecord(row: RecordRow): AuditRecord {
  return {
    id: row.event_id,
    type: row.event_type,
    subject: row.subject ?? undefined,
    correlationId: row.correlation_id,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
    payload: row.payload,
  };
}

/** Appends in the consumer's tenant transaction (`client`), whose inbox row is part of it. */
export function postgresAuditAppender(client: pg.ClientBase, tenantId: string): AuditAppender {
  return {
    async append(fact) {
      const { rowCount } = await client.query(
        `INSERT INTO audit_records
           (tenant_id, event_id, event_type, subject, correlation_id, occurred_at, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, event_id) DO NOTHING`,
        [
          tenantId,
          fact.id,
          fact.type,
          fact.subject ?? null,
          fact.correlationId,
          fact.occurredAt,
          JSON.stringify(fact.payload),
        ],
      );
      if (rowCount === 1) return 'recorded';
      const { rows } = await client.query<Pick<RecordRow, 'event_type'>>(
        'SELECT event_type FROM audit_records WHERE tenant_id = $1 AND event_id = $2',
        [tenantId, fact.id],
      );
      return rows[0]?.event_type === fact.type ? 'duplicate' : 'id-taken';
    },
  };
}

const SELECT_RECORDS = `SELECT event_id, event_type, subject, correlation_id, occurred_at,
       recorded_at, payload FROM audit_records`;
const NEWEST_FIRST = 'ORDER BY occurred_at DESC, event_id DESC';
/** The newest records of a tenant ($1). Exported so that a test can check the plan of this text. */
export const FIRST_PAGE_SQL = `${SELECT_RECORDS}
  WHERE tenant_id = $1 ${NEWEST_FIRST} LIMIT $2`;
/** The records after a cursor ($2, $3), which must stay a row comparison to use the index. */
export const NEXT_PAGE_SQL = `${SELECT_RECORDS}
  WHERE tenant_id = $1 AND (occurred_at, event_id) < ($2, $3) ${NEWEST_FIRST} LIMIT $4`;

/** Reads through the app role. */
export function postgresAuditReader(pool: pg.Pool): AuditReader {
  return {
    async read(tenantId, { limit, before }) {
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        before === undefined
          ? client.query<RecordRow>(FIRST_PAGE_SQL, [tenantId, limit])
          : client.query<RecordRow>(NEXT_PAGE_SQL, [tenantId, before.occurredAt, before.id, limit]),
      );
      return rows.map(toRecord);
    },
  };
}
