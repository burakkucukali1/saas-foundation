// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Deny by default (docs/adr/0013): every operation requires a valid access token (Bearer, from
// Keycloak; docs/adr/0009) and names the permission it needs. The access service decides whether the
// caller holds it in the tenant of the path; the database keeps tenants apart as well (row-level
// security, docs/adr/0010). Read only: audit records are written from events, never over HTTP, and
// never changed or removed (docs/adr/0020).
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { z } from 'zod';
import { PAGE_SIZE } from '../../domain/audit-record.ts';

export const API_INFO: ApiInfo = {
  title: 'audit service',
  version: '0.1.0',
  description:
    "The tenant's audit records: the facts the foundation's services published, newest first.",
};

/** Opaque to clients: where the next page starts (base64url). */
export const CURSOR = /^[A-Za-z0-9_-]{1,200}$/;

export const auditRecordSchema = z.strictObject({
  id: z.uuid().describe('The id of the event the record is of'),
  type: z.string().describe('The event type, such as access.role.changed.v1'),
  source: z.string().describe('The service that published the event'),
  subject: z.string().optional().describe('The user the event is about, when it names one'),
  correlationId: z.string(),
  occurredAt: z.iso.datetime(),
  recordedAt: z.iso.datetime(),
  payload: z.record(z.string(), z.unknown()).describe("The event's payload, by its contract"),
});

export const auditRecordsSchema = z.strictObject({
  items: z.array(auditRecordSchema),
  nextCursor: z.string().regex(CURSOR).optional().describe('Absent on the last page'),
});

/** All of a tenant's data is the tenant's; its id leads the path (docs/adr/0010). */
export const tenantParams = z.strictObject({ tenantId: z.uuid() });

export const listAuditRecordsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE.max).default(PAGE_SIZE.default),
  cursor: z.string().regex(CURSOR).optional().describe('nextCursor of the page before'),
});

export const auditOperations = [
  {
    operationId: 'listAuditRecords',
    method: 'get',
    path: '/tenants/:tenantId/audit-records',
    summary: "The tenant's audit records, newest first",
    params: tenantParams,
    query: listAuditRecordsQuery,
    responses: { 200: { description: 'A page of audit records', schema: auditRecordsSchema } },
    permission: 'audit.records.read',
  },
] as const satisfies readonly ApiOperation[];
