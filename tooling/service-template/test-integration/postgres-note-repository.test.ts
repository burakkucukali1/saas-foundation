import path from 'node:path';
import {
  createPool,
  rowSecurityProblems,
  runMigrations,
  withSettingsTransaction,
  withTenantTransaction,
} from '@workspace/db';
import { OUTBOX_RELAY_SETTING } from '@workspace/messaging';
import { createLogger } from '@workspace/logger';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SERVICE_NAME } from '../src/config.ts';
import { noteCreated } from '../src/application/events.ts';
import type { Note } from '../src/domain/note.ts';
import { postgresNoteRepository } from '../src/infrastructure/postgres-note-repository.ts';

// The PostgreSQL adapter against a real database, migrated by the service's own migrations and used
// through the app role, as in production. Each test starts from an empty table.

const logger = createLogger({ name: '__name__-it', level: 'silent' });
let postgres: TestPostgres | undefined;
let appPool: pg.Pool | undefined;
let migratorPool: pg.Pool | undefined;

function database(): TestPostgres {
  if (postgres === undefined) throw new Error('PostgreSQL did not start');
  return postgres;
}

function app(): pg.Pool {
  if (appPool === undefined) throw new Error('no app pool');
  return appPool;
}

function migrator(): pg.Pool {
  if (migratorPool === undefined) throw new Error('no migrator pool');
  return migratorPool;
}

beforeAll(async () => {
  postgres = await startTestPostgres({ extraServices: [SERVICE_NAME] });
  const migratorUrl = database().connectionString(`${SERVICE_NAME}_migrator`, SERVICE_NAME);
  await runMigrations({
    service: SERVICE_NAME,
    connectionString: migratorUrl,
    directory: path.join(import.meta.dirname, '..', 'migrations'),
    logger,
  });
  migratorPool = createPool({
    connectionString: migratorUrl,
    applicationName: '__name__-it',
    logger,
  });
  appPool = createPool({
    connectionString: database().connectionString(`${SERVICE_NAME}_app`, SERVICE_NAME),
    applicationName: '__name__-it',
    logger,
  });
});

afterAll(async () => {
  await appPool?.end();
  await migratorPool?.end();
  await postgres?.stop();
});

beforeEach(async () => {
  await migrator().query('TRUNCATE notes, outbox');
});

// Fictional tenants.
const TENANT_A = '0a0a0a0a-0000-4000-8000-00000000000a';
const TENANT_B = '0b0b0b0b-0000-4000-8000-00000000000b';

function note(id: number, title: string, createdAt: string): Note {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    title,
    body: `Body of ${title}`,
    createdAt: new Date(createdAt),
  };
}

/** Adds a note with its event, as the use case does. */
function add(tenantId: string, item: Note): Promise<void> {
  return postgresNoteRepository(app()).add(tenantId, item, noteCreated(item, 'req-test'));
}

/** The outbox as the relay sees it (all tenants). */
async function outbox(): Promise<{ tenant_id: string; type: string; payload: unknown }[]> {
  return withSettingsTransaction(app(), { [OUTBOX_RELAY_SETTING]: 'on' }, async (client) => {
    const { rows } = await client.query<{ tenant_id: string; type: string; payload: unknown }>(
      'SELECT tenant_id, type, payload FROM outbox ORDER BY occurred_at',
    );
    return rows;
  });
}

describe('postgresNoteRepository', () => {
  it('stores a note and reads it back unchanged', async () => {
    const atlas = note(1, 'Atlas', '2026-12-15T10:00:00.000Z');
    await add(TENANT_A, atlas);
    await expect(postgresNoteRepository(app()).findById(TENANT_A, atlas.id)).resolves.toEqual(
      atlas,
    );
  });

  it('finds nothing for an unknown id', async () => {
    await expect(
      postgresNoteRepository(app()).findById(TENANT_A, '00000000-0000-4000-8000-000000000999'),
    ).resolves.toBeUndefined();
  });

  it('lists newest first, up to the limit', async () => {
    const notes = postgresNoteRepository(app());
    await add(TENANT_A, note(1, 'Atlas', '2026-12-15T10:00:00.000Z'));
    await add(TENANT_A, note(2, 'Boreas', '2026-12-15T11:00:00.000Z'));
    await add(TENANT_A, note(3, 'Calypso', '2026-12-15T12:00:00.000Z'));
    const listed = await notes.list(TENANT_A, 2);
    expect(listed.map((item) => item.title)).toEqual(['Calypso', 'Boreas']);
  });

  it('refuses a duplicate id within a tenant (primary key)', async () => {
    await add(TENANT_A, note(1, 'Atlas', '2026-12-15T10:00:00.000Z'));
    await expect(add(TENANT_A, note(1, 'Again', '2026-12-15T13:00:00.000Z'))).rejects.toThrow(
      /duplicate key/,
    );
  });

  it('writes the note.created event to the outbox with the note, and no event when the note fails', async () => {
    const atlas = note(1, 'Atlas', '2026-12-15T10:00:00.000Z');
    await add(TENANT_A, atlas);
    await expect(add(TENANT_A, note(1, 'Again', '2026-12-15T13:00:00.000Z'))).rejects.toThrow(
      /duplicate key/,
    );
    expect(await outbox()).toEqual([
      { tenant_id: TENANT_A, type: '__name__.note.created.v1', payload: { noteId: atlas.id } },
    ]);
  });

  it('keeps each tenant to its own notes, also under the same id', async () => {
    const notes = postgresNoteRepository(app());
    const atlas = note(1, 'Atlas', '2026-12-15T10:00:00.000Z');
    const boreas = note(1, 'Boreas', '2026-12-15T11:00:00.000Z');
    await add(TENANT_A, atlas);
    await add(TENANT_B, boreas);
    await expect(notes.findById(TENANT_A, atlas.id)).resolves.toEqual(atlas);
    await expect(notes.findById(TENANT_B, boreas.id)).resolves.toEqual(boreas);
    expect((await notes.list(TENANT_B, 10)).map((item) => item.title)).toEqual(['Boreas']);
  });
});

describe('the notes table', () => {
  it('belongs to the migrator; the app role may change rows but not the table', async () => {
    const owner = await app().query<{ tableowner: string }>(
      "SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'notes'",
    );
    expect(owner.rows).toEqual([{ tableowner: `${SERVICE_NAME}_migrator` }]);
    await expect(app().query('ALTER TABLE notes ADD COLUMN extra text')).rejects.toThrow(
      /must be owner/,
    );
    await expect(app().query('TRUNCATE notes')).rejects.toThrow(/permission denied/);
  });

  it('is read by a runtime role that is neither its owner nor BYPASSRLS, under FORCE row-level security', async () => {
    const { rows } = await app().query<{ superuser: boolean; bypassrls: boolean }>(
      'SELECT rolsuper AS superuser, rolbypassrls AS bypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(rows).toEqual([{ superuser: false, bypassrls: false }]);
    expect(await rowSecurityProblems(app())).toEqual([]);
  });

  it('returns only the current tenant rows to a query without a tenant filter', async () => {
    await add(TENANT_A, note(1, 'Atlas', '2026-12-15T10:00:00.000Z'));
    await add(TENANT_B, note(2, 'Boreas', '2026-12-15T11:00:00.000Z'));
    const unfiltered = (tenantId: string) =>
      withTenantTransaction(app(), tenantId, async (client) =>
        (await client.query<{ title: string }>('SELECT title FROM notes')).rows.map(
          (row) => row.title,
        ),
      );
    expect(await unfiltered(TENANT_A)).toEqual(['Atlas']);
    expect(await unfiltered(TENANT_B)).toEqual(['Boreas']);
  });

  it('returns zero rows and accepts no writes without a tenant context', async () => {
    await add(TENANT_A, note(1, 'Atlas', '2026-12-15T10:00:00.000Z'));
    expect((await app().query('SELECT title FROM notes')).rows).toEqual([]);
    await expect(
      app().query(
        'INSERT INTO notes (tenant_id, id, title, created_at) VALUES ($1, gen_random_uuid(), $2, now())',
        [TENANT_A, 'Sneaky'],
      ),
    ).rejects.toThrow(/row-level security policy/);
    const updated = await app().query("UPDATE notes SET title = 'Changed'");
    const deleted = await app().query('DELETE FROM notes');
    expect([updated.rowCount, deleted.rowCount]).toEqual([0, 0]);
  });
});
