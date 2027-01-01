// Presentation layer: translates HTTP to use cases and back. registerOperations has already parsed
// params, query and body with the schemas in operations.ts, the same ones openapi.json publishes.
import { HttpProblem, type OperationHandlers } from '@workspace/http';
import { z } from 'zod';
import { PageSizeError, type AuditUseCases } from '../../application/audit.ts';
import { sourceOf, type AuditRecord, type RecordPosition } from '../../domain/audit-record.ts';
import type { auditOperations, auditRecordSchema } from './operations.ts';

// Milliseconds exactly, as encodeCursor writes them and the database stores the events' times.
const cursorSchema = z.strictObject({ occurredAt: z.iso.datetime({ precision: 3 }), id: z.uuid() });

/** The cursor of a position: base64url of JSON, opaque to clients (they only hand it back). */
export function encodeCursor(position: RecordPosition): string {
  const json = JSON.stringify({ occurredAt: position.occurredAt.toISOString(), id: position.id });
  return Buffer.from(json, 'utf8').toString('base64url');
}

/** The position of a cursor; a cursor this service did not make is a 400. */
export function decodeCursor(cursor: string): RecordPosition {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    json = undefined;
  }
  const parsed = cursorSchema.safeParse(json);
  if (!parsed.success) throw new HttpProblem(400, { detail: 'The cursor is not valid.' });
  return { occurredAt: new Date(parsed.data.occurredAt), id: parsed.data.id };
}

function toJson(record: AuditRecord): z.input<typeof auditRecordSchema> {
  return {
    id: record.id,
    type: record.type,
    source: sourceOf(record.type),
    ...(record.subject === undefined ? {} : { subject: record.subject }),
    correlationId: record.correlationId,
    occurredAt: record.occurredAt.toISOString(),
    recordedAt: record.recordedAt.toISOString(),
    payload: record.payload,
  };
}

export function auditRecordHandlers(
  audit: AuditUseCases,
): OperationHandlers<typeof auditOperations> {
  return {
    listAuditRecords: async ({ params, query }, _request, response) => {
      const page = await audit
        .listRecords(params.tenantId, {
          limit: query.limit,
          ...(query.cursor === undefined ? {} : { before: decodeCursor(query.cursor) }),
        })
        .catch((error: unknown) => {
          // The query schema keeps the page size in range; this is the use case's own guard.
          if (error instanceof PageSizeError) throw new HttpProblem(400, { detail: error.message });
          throw error;
        });
      response.json({
        items: page.records.map(toJson),
        ...(page.next === undefined ? {} : { nextCursor: encodeCursor(page.next) }),
      });
    },
  };
}
