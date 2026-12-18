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
      return rowCount === 1;
    },
  };
}

/** Reads through the app role. */
export function postgresAuditReader(pool: pg.Pool): AuditReader {
  return {
    async read(tenantId, { limit, before }) {
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        before === undefined
          ? client.query<RecordRow>(
              `SELECT event_id, event_type, subject, correlation_id, occurred_at, recorded_at, payload
                 FROM audit_records WHERE tenant_id = $1
                ORDER BY recorded_at DESC, event_id DESC LIMIT $2`,
              [tenantId, limit],
            )
          : client.query<RecordRow>(
              `SELECT event_id, event_type, subject, correlation_id, occurred_at, recorded_at, payload
                 FROM audit_records WHERE tenant_id = $1 AND (recorded_at, event_id) < ($2, $3)
                ORDER BY recorded_at DESC, event_id DESC LIMIT $4`,
              [tenantId, before.recordedAt, before.id, limit],
            ),
      );
      return rows.map(toRecord);
    },
  };
}
