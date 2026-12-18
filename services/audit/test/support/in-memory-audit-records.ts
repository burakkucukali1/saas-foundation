import type { AuditAppender, AuditReader, ReceivedFact } from '../../src/application/audit.ts';
import { isOlder, type AuditRecord } from '../../src/domain/audit-record.ts';

/**
 * Both audit ports over one array, in the order PostgreSQL reads them (newest first, then by id).
 * The PostgreSQL adapters are tested against a real database in test-integration/.
 */
export function inMemoryAuditRecords(clock: () => Date): {
  readonly records: Map<string, AuditRecord[]>;
  appender(tenantId: string): AuditAppender;
  readonly reader: AuditReader;
  reset(): void;
} {
  const records = new Map<string, AuditRecord[]>();
  const of = (tenantId: string): AuditRecord[] => {
    const found = records.get(tenantId) ?? [];
    records.set(tenantId, found);
    return found;
  };
  return {
    records,
    appender(tenantId) {
      return {
        append(fact: ReceivedFact) {
          const tenant = of(tenantId);
          if (tenant.some((record) => record.id === fact.id)) return Promise.resolve(false);
          tenant.push({ ...fact, recordedAt: clock() });
          return Promise.resolve(true);
        },
      };
    },
    reader: {
      read(tenantId, { limit, before }) {
        const sorted = [...of(tenantId)].sort((a, b) => (isOlder(a, b) ? 1 : -1));
        const page = sorted.filter((record) => before === undefined || isOlder(record, before));
        return Promise.resolve(page.slice(0, limit));
      },
    },
    reset() {
      records.clear();
    },
  };
}
