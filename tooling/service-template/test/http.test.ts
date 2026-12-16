import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { noteUseCases } from '../src/application/notes.ts';
import { createServiceApp, openApiDocument } from '../src/presentation/http/app.ts';
import { bearer, fakeAccessClient, fakeVerifier } from './support/fake-access.ts';
import { inMemoryNoteRepository } from './support/in-memory-note-repository.ts';

// The HTTP layer with the in-memory repository, a fake token verifier and a fake access service; the
// PostgreSQL adapter is covered in test-integration/.

let server: Server;
let base: string;
let ids = 0;
const repository = inMemoryNoteRepository();
const TENANT = '0a0a0a0a-0000-4000-8000-00000000000a';
const OTHER_TENANT = '0b0b0b0b-0000-4000-8000-00000000000b';
// Fictional users: a writer of both tenants, a reader of TENANT, the reader of one note, and a user
// the access service cannot answer for.
const WRITER = 'user-writer';
const READER = 'user-reader';
const NOTE_READER = 'user-note-reader';
const STRANGER = 'user-stranger';
const UNANSWERED = 'user-unanswered';
const ONE_NOTE = '00000000-0000-4000-8000-000000000001';
const access = fakeAccessClient((check) => {
  if (check.subject === UNANSWERED) throw new Error('outage');
  if (check.subject === WRITER) return true;
  if (check.permission !== '__name__.notes.read' || check.tenantId !== TENANT) return false;
  if (check.subject === READER) return true;
  return check.subject === NOTE_READER && check.resource?.id === ONE_NOTE;
});
const auth = bearer(WRITER);

beforeAll(async () => {
  const app = createServiceApp({
    logger: createLogger({ name: '__name__-test', level: 'silent' }),
    notes: noteUseCases({
      notes: repository,
      clock: () => new Date('2026-12-15T10:00:00.000Z'),
      newId: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
    }),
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

function post(body: unknown, contentType = 'application/json') {
  return fetch(`${base}/tenants/${TENANT}/notes`, {
    method: 'POST',
    headers: { ...auth, 'content-type': contentType },
    body: JSON.stringify(body),
  });
}

describe('notes over HTTP', () => {
  it('creates a note and serves it at its location', async () => {
    const created = await post({ title: 'Atlas', body: 'First note' });
    expect(created.status).toBe(201);
    const note = (await created.json()) as { id: string };
    expect(note).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      title: 'Atlas',
      body: 'First note',
      createdAt: '2026-12-15T10:00:00.000Z',
    });
    expect(created.headers.get('location')).toBe(`/tenants/${TENANT}/notes/${note.id}`);
    const fetched = await fetch(`${base}/tenants/${TENANT}/notes/${note.id}`, { headers: auth });
    expect(await fetched.json()).toEqual(note);
  });

  it('gives the event of a new note the request id as correlation id', async () => {
    const created = await fetch(`${base}/tenants/${TENANT}/notes`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', 'x-request-id': 'req-correlated-1' },
      body: JSON.stringify({ title: 'Delphinus' }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(repository.events.at(-1)).toEqual({
      tenantId: TENANT,
      event: {
        type: '__name__.note.created.v1',
        payload: { noteId: id },
        correlationId: 'req-correlated-1',
        occurredAt: new Date('2026-12-15T10:00:00.000Z'),
      },
    });
  });

  it('gives the event a new correlation id when the request id is not acceptable', async () => {
    const created = await fetch(`${base}/tenants/${TENANT}/notes`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', 'x-request-id': 'has space' },
      body: JSON.stringify({ title: 'Eridanus' }),
    });
    expect(created.status).toBe(201);
    const correlationId = repository.events.at(-1)?.event.correlationId;
    expect(correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(created.headers.get('x-request-id')).toBe(correlationId);
  });

  it('lists notes up to the limit', async () => {
    expect((await post({ title: 'Boreas' })).status).toBe(201);
    expect((await post({ title: 'Cetus' })).status).toBe(201);
    const response = await fetch(`${base}/tenants/${TENANT}/notes?limit=1`, { headers: auth });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { items: unknown[] }).items).toHaveLength(1);
  });

  it.each([
    [{ title: '' }, 400],
    [{ title: 'Atlas', extra: true }, 400],
    [{ title: 'Atlas\u0000' }, 400],
    [{ title: '   ' }, 422],
  ])('rejects %j with %i', async (body, status) => {
    const response = await post(body);
    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
  });

  it('answers 404 for a missing note and 400 for a malformed id', async () => {
    expect(
      (
        await fetch(`${base}/tenants/${TENANT}/notes/00000000-0000-4000-8000-000000000999`, {
          headers: auth,
        })
      ).status,
    ).toBe(404);
    expect(
      (await fetch(`${base}/tenants/${TENANT}/notes/not-a-uuid`, { headers: auth })).status,
    ).toBe(400);
  });

  it('rejects unknown query parameters and an out-of-range limit', async () => {
    expect((await fetch(`${base}/tenants/${TENANT}/notes?limit=0`, { headers: auth })).status).toBe(
      400,
    );
    expect((await fetch(`${base}/tenants/${TENANT}/notes?debug=1`, { headers: auth })).status).toBe(
      400,
    );
  });

  it('serves a note only under its own tenant', async () => {
    const created = await post({ title: 'Dione' });
    const note = (await created.json()) as { id: string };
    expect(
      (await fetch(`${base}/tenants/${OTHER_TENANT}/notes/${note.id}`, { headers: auth })).status,
    ).toBe(404);
    const listed = await fetch(`${base}/tenants/${OTHER_TENANT}/notes`, { headers: auth });
    expect(await listed.json()).toEqual({ items: [] });
  });

  it('answers 503 for a tenant whose data the service cannot reach yet', async () => {
    const provisioning = '0c0c0c0c-0000-4000-8000-00000000000c';
    repository.unavailable.add(provisioning);
    const response = await fetch(`${base}/tenants/${provisioning}/notes`, { headers: auth });
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toMatch(/^application\/problem\+json/);
    expect(await response.json()).toMatchObject({
      status: 503,
      detail: 'The tenant is not available yet. Try again later.',
    });
  });

  it('answers 400 for a tenant id that is not a UUID', async () => {
    expect((await fetch(`${base}/tenants/not-a-uuid/notes`, { headers: auth })).status).toBe(400);
  });

  it('reports readiness without a token', async () => {
    expect((await fetch(`${base}/health/ready`)).status).toBe(200);
  });
});

describe('access to notes', () => {
  const list = (subject: string, tenantId = TENANT) =>
    fetch(`${base}/tenants/${tenantId}/notes`, { headers: bearer(subject) });
  const get = (subject: string, id: string) =>
    fetch(`${base}/tenants/${TENANT}/notes/${id}`, { headers: bearer(subject) });

  it.each([
    ['no token', {}],
    ['an invalid token', { authorization: 'Bearer expired-token' }],
  ])('answers 401 with %s, before asking the access service', async (_case, headers) => {
    const before = access.checks.length;
    const response = await fetch(`${base}/tenants/${TENANT}/notes`, { headers });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer/);
    expect(access.checks.length).toBe(before);
  });

  it('asks for the operation’s permission in the tenant of the path, forwarding the token', async () => {
    expect((await list(READER)).status).toBe(200);
    expect(access.checks.at(-1)).toEqual({
      token: 'token-of-user-reader',
      subject: READER,
      tenantId: TENANT,
      permission: '__name__.notes.read',
    });
  });

  it('denies by default: 403 for a caller without the permission, or in another tenant', async () => {
    expect((await list(STRANGER)).status).toBe(403);
    expect((await list(READER, OTHER_TENANT)).status).toBe(403);
    const created = await fetch(`${base}/tenants/${TENANT}/notes`, {
      method: 'POST',
      headers: { ...bearer(READER), 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Not allowed' }),
    });
    expect(created.status).toBe(403);
  });

  it('lets the reader of one note read that note and no other', async () => {
    expect((await get(NOTE_READER, ONE_NOTE)).status).toBe(200);
    expect(access.checks.at(-1)?.resource).toEqual({ type: 'note', id: ONE_NOTE });
    expect((await get(NOTE_READER, '00000000-0000-4000-8000-000000000002')).status).toBe(403);
    expect((await list(NOTE_READER)).status).toBe(403);
  });

  it('fails closed with 503 when the access service gives no decision', async () => {
    expect((await list(UNANSWERED)).status).toBe(503);
  });

  it('checks params before asking: a malformed tenant id is 400, not a question', async () => {
    const before = access.checks.length;
    expect((await list(WRITER, 'not-a-uuid')).status).toBe(400);
    expect(access.checks.length).toBe(before);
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
