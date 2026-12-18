import { beforeEach, describe, expect, it } from 'vitest';
import { auditUseCases, PageSizeError, type ReceivedFact } from '../src/application/audit.ts';
import { inMemoryAuditRecords } from './support/in-memory-audit-records.ts';

const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const OTHER_TENANT = '0b0b0b0b-0000-4000-8000-00000000000b';

let now = 0;
// Each recording a millisecond after the one before; set `now` back to record a tie.
const store = inMemoryAuditRecords(() => new Date(Date.UTC(2026, 11, 15, 10) + now++));
const audit = auditUseCases({ reader: store.reader });

function fact(n: number, overrides: Partial<ReceivedFact> = {}): ReceivedFact {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    type: 'access.role.changed.v1',
    subject: undefined,
    correlationId: `req-${String(n)}`,
    occurredAt: new Date('2026-12-15T09:00:00.000Z'),
    payload: { roleId: '0c0c0c0c-0000-4000-8000-00000000000c' },
    ...overrides,
  };
}

async function recordAll(count: number, tenantId = TENANT): Promise<void> {
  for (let n = 1; n <= count; n += 1) {
    await audit.record(store.appender(tenantId), fact(n));
  }
}

beforeEach(() => {
  store.reset();
  now = 0;
});

describe('recording an event', () => {
  it('appends a record of it to its tenant', async () => {
    expect(await audit.record(store.appender(TENANT), fact(1, { subject: 'user-a' }))).toBe(
      'recorded',
    );
    expect(store.records.get(TENANT)).toEqual([
      expect.objectContaining({ id: fact(1).id, subject: 'user-a', correlationId: 'req-1' }),
    ]);
  });

  it('records a redelivered event once', async () => {
    await audit.record(store.appender(TENANT), fact(1));
    expect(await audit.record(store.appender(TENANT), fact(1))).toBe('duplicate');
    expect(store.records.get(TENANT)).toHaveLength(1);
  });
});

describe('listing records', () => {
  it('lists them newest first, a page at a time, until the last page', async () => {
    await recordAll(5);
    const first = await audit.listRecords(TENANT, { limit: 2 });
    expect(first.records.map((record) => record.correlationId)).toEqual(['req-5', 'req-4']);
    expect(first.next).toBeDefined();
    const second = await audit.listRecords(TENANT, {
      limit: 2,
      ...(first.next && { before: first.next }),
    });
    expect(second.records.map((record) => record.correlationId)).toEqual(['req-3', 'req-2']);
    const last = await audit.listRecords(TENANT, {
      limit: 2,
      ...(second.next && { before: second.next }),
    });
    expect(last.records.map((record) => record.correlationId)).toEqual(['req-1']);
    expect(last.next).toBeUndefined();
  });

  it('has no next page when the records fill the page exactly', async () => {
    await recordAll(2);
    const page = await audit.listRecords(TENANT, { limit: 2 });
    expect(page.records).toHaveLength(2);
    expect(page.next).toBeUndefined();
  });

  it('pages through records recorded in the same millisecond without losing one', async () => {
    for (let n = 1; n <= 3; n += 1) {
      now = 0;
      await audit.record(store.appender(TENANT), fact(n));
    }
    const first = await audit.listRecords(TENANT, { limit: 2 });
    const rest = await audit.listRecords(TENANT, {
      limit: 2,
      ...(first.next && { before: first.next }),
    });
    expect([...first.records, ...rest.records].map((record) => record.correlationId)).toEqual([
      'req-3',
      'req-2',
      'req-1',
    ]);
  });

  it('lists 50 by default', async () => {
    await recordAll(51);
    expect((await audit.listRecords(TENANT, {})).records).toHaveLength(50);
  });

  it('lists only the records of the tenant asked for', async () => {
    await recordAll(2, OTHER_TENANT);
    expect(await audit.listRecords(TENANT, {})).toEqual({ records: [], next: undefined });
  });

  it.each([1, 100])('accepts a page of %d records', async (limit) => {
    await recordAll(101);
    expect((await audit.listRecords(TENANT, { limit })).records).toHaveLength(limit);
  });

  it.each([0, 101, 1.5])('refuses a page of %d records', async (limit) => {
    await expect(audit.listRecords(TENANT, { limit })).rejects.toBeInstanceOf(PageSizeError);
  });
});
