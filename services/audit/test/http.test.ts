import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditUseCases } from '../src/application/audit.ts';
import { createServiceApp, openApiDocument } from '../src/presentation/http/app.ts';
import { encodeCursor } from '../src/presentation/http/handlers.ts';
import { bearer, fakeAccessClient, fakeVerifier } from './support/fake-access.ts';
import { inMemoryAuditRecords } from './support/in-memory-audit-records.ts';

// The HTTP layer with the in-memory records, a fake token verifier and a fake access service; the
// PostgreSQL adapters are covered in test-integration/.

let server: Server;
let base: string;
let now = 0;
const store = inMemoryAuditRecords(() => new Date(Date.UTC(2026, 11, 15, 10) + now++));
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const OTHER_TENANT = '0b0b0b0b-0000-4000-8000-00000000000b';
// Fictional users: an auditor of both tenants, a reader of TENANT only, a user without the
// permission, and a user the access service cannot answer for.
const AUDITOR = 'user-auditor';
const READER = 'user-reader';
const STRANGER = 'user-stranger';
const UNANSWERED = 'user-unanswered';
const access = fakeAccessClient((check) => {
  if (check.subject === UNANSWERED) throw new Error('outage');
  if (check.permission !== 'audit.records.read') return false;
  if (check.subject === AUDITOR) return true;
  return check.subject === READER && check.tenantId === TENANT;
});
const auth = bearer(AUDITOR);

beforeAll(async () => {
  const app = createServiceApp({
    logger: createLogger({ name: 'audit-test', level: 'silent' }),
    audit: auditUseCases({ reader: store.reader }),
    verifier: fakeVerifier,
    access,
    readiness: { database: () => Promise.resolve() },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  store.reset();
  now = 0;
});

async function record(count: number, tenantId = TENANT): Promise<void> {
  for (let n = 1; n <= count; n += 1) {
    await store.appender(tenantId).append({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      type: 'tenancy.member.added.v1',
      subject: `user-${String(n)}`,
      correlationId: `req-${String(n)}`,
      occurredAt: new Date('2026-12-15T09:00:00.000Z'),
      payload: { subject: `user-${String(n)}`, version: n },
    });
  }
}

interface Page {
  readonly items: readonly { readonly correlationId: string }[];
  readonly nextCursor?: string;
}

async function list(
  query = '',
  tenantId = TENANT,
  headers: Record<string, string> = auth,
): Promise<Response> {
  return fetch(`${base}/tenants/${tenantId}/audit-records${query}`, { headers });
}

describe('audit records over HTTP', () => {
  it('lists the tenant’s records newest first, with their source', async () => {
    await record(2);
    await store.appender(TENANT).append({
      id: '0f000000-0000-4000-8000-000000000001',
      type: 'access.role.changed.v1',
      subject: undefined,
      correlationId: 'req-role',
      occurredAt: new Date('2026-12-15T09:30:00.000Z'),
      payload: { roleId: '0c0c0c0c-0000-4000-8000-00000000000c' },
    });
    const response = await list();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          id: '0f000000-0000-4000-8000-000000000001',
          type: 'access.role.changed.v1',
          source: 'access',
          correlationId: 'req-role',
          occurredAt: '2026-12-15T09:30:00.000Z',
          recordedAt: '2026-12-15T10:00:00.002Z',
          payload: { roleId: '0c0c0c0c-0000-4000-8000-00000000000c' },
        },
        expect.objectContaining({ correlationId: 'req-2', subject: 'user-2', source: 'tenancy' }),
        expect.objectContaining({ correlationId: 'req-1', subject: 'user-1' }),
      ],
    });
  });

  it('pages with the cursor of the page before, until the last page has none', async () => {
    await record(5);
    const seen: string[] = [];
    let query = '?limit=2';
    for (let pages = 1; ; pages += 1) {
      const response = await list(query);
      expect(response.status).toBe(200);
      const page = (await response.json()) as Page;
      seen.push(...page.items.map((item) => item.correlationId));
      if (page.nextCursor === undefined) {
        expect(pages).toBe(3);
        break;
      }
      query = `?limit=2&cursor=${page.nextCursor}`;
    }
    expect(seen).toEqual(['req-5', 'req-4', 'req-3', 'req-2', 'req-1']);
  });

  it('pages by when the events happened, to the millisecond, not by recording or id', async () => {
    // Recorded in the order 2, 3, 1; the ids run against the times.
    for (const n of [2, 3, 1]) {
      await store.appender(TENANT).append({
        id: `00000000-0000-4000-8000-00000000000${String(9 - n)}`,
        type: 'tenancy.member.added.v1',
        subject: 'user-a',
        correlationId: `req-${String(n)}`,
        occurredAt: new Date(`2026-12-15T09:00:00.00${String(n)}Z`),
        payload: {},
      });
    }
    const seen: string[] = [];
    let query = '?limit=1';
    for (let pages = 0; pages < 5; pages += 1) {
      const page = (await (await list(query)).json()) as Page;
      seen.push(...page.items.map((item) => item.correlationId));
      if (page.nextCursor === undefined) break;
      query = `?limit=1&cursor=${page.nextCursor}`;
    }
    expect(seen).toEqual(['req-3', 'req-2', 'req-1']);
  });

  it.each([
    ['not base64url', '?cursor=***'],
    ['not JSON', `?cursor=${Buffer.from('plain').toString('base64url')}`],
    [
      'not a position',
      `?cursor=${Buffer.from(JSON.stringify({ occurredAt: 'yesterday', id: 'x' })).toString('base64url')}`,
    ],
    [
      'a time more precise than a cursor of this service',
      `?cursor=${Buffer.from(JSON.stringify({ occurredAt: '2026-12-15T09:00:00.000001Z', id: '00000000-0000-4000-8000-000000000001' })).toString('base64url')}`,
    ],
    [
      'a cursor by recording time, as made before docs/adr/0063',
      `?cursor=${Buffer.from(JSON.stringify({ recordedAt: '2026-12-15T10:00:00.001Z', id: '00000000-0000-4000-8000-000000000001' })).toString('base64url')}`,
    ],
    ['too small a page', '?limit=0'],
    ['too large a page', '?limit=101'],
    ['an unknown parameter', '?type=access.role.changed.v1'],
  ])('answers 400 for %s', async (_case, query) => {
    const response = await list(query);
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
  });

  it.each([1, 100])('serves a page of %d records', async (limit) => {
    await record(101);
    const response = await list(`?limit=${String(limit)}`);
    expect(response.status).toBe(200);
    expect(((await response.json()) as Page).items).toHaveLength(limit);
  });

  it('accepts a cursor it made, also of a record that is not there', async () => {
    await record(3);
    const cursor = encodeCursor({
      occurredAt: new Date('2026-12-15T09:00:00.000Z'),
      id: '00000000-0000-4000-8000-000000000003',
    });
    const page = (await (await list(`?cursor=${cursor}`)).json()) as Page;
    expect(page.items.map((item) => item.correlationId)).toEqual(['req-2', 'req-1']);
  });

  it('lists only the records of the tenant of the path', async () => {
    await record(2, OTHER_TENANT);
    expect(await (await list()).json()).toEqual({ items: [] });
  });

  it('answers 400 for a tenant id that is not a UUID', async () => {
    expect((await list('', 'not-a-uuid')).status).toBe(400);
  });

  it('has no operation that changes or removes a record', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await fetch(`${base}/tenants/${TENANT}/audit-records`, {
        method,
        headers: { ...auth, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(response.status).toBe(404);
    }
  });

  it('reports readiness without a token', async () => {
    expect((await fetch(`${base}/health/ready`)).status).toBe(200);
  });
});

describe('access to audit records', () => {
  it.each([
    ['no token', {}],
    ['an invalid token', { authorization: 'Bearer expired-token' }],
  ])('answers 401 with %s, before asking the access service', async (_case, headers) => {
    const before = access.checks.length;
    const response = await list('', TENANT, headers);
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer/);
    expect(access.checks.length).toBe(before);
  });

  it('asks for audit.records.read in the tenant of the path, forwarding the token', async () => {
    expect((await list('', TENANT, bearer(READER))).status).toBe(200);
    expect(access.checks.at(-1)).toEqual({
      token: 'token-of-user-reader',
      subject: READER,
      tenantId: TENANT,
      permission: 'audit.records.read',
    });
  });

  it('denies by default: 403 without the permission, or in another tenant', async () => {
    expect((await list('', TENANT, bearer(STRANGER))).status).toBe(403);
    expect((await list('', OTHER_TENANT, bearer(READER))).status).toBe(403);
  });

  it('fails closed with 503 when the access service gives no decision', async () => {
    expect((await list('', TENANT, bearer(UNANSWERED))).status).toBe(503);
  });
});

describe('openapi.json', () => {
  it('is up to date with the operations (run `pnpm openapi` after changing them)', () => {
    const committed: unknown = JSON.parse(
      readFileSync(path.join(import.meta.dirname, '..', 'openapi.json'), 'utf8'),
    );
    expect(committed).toEqual(openApiDocument());
  });
});
