import path from 'node:path';
import { createPool, runMigrations } from '@workspace/db';
import { createLogger } from '@workspace/logger';
import { startTestPostgres, type TestPostgres } from '@workspace/testing';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SERVICE_NAME } from '../src/config.ts';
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
  await migrator().query('TRUNCATE notes');
});

function note(id: number, title: string, createdAt: string): Note {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    title,
    body: `Body of ${title}`,
    createdAt: new Date(createdAt),
  };
}

describe('postgresNoteRepository', () => {
  it('stores a note and reads it back unchanged', async () => {
    const atlas = note(1, 'Atlas', '2026-12-15T10:00:00.000Z');
    await postgresNoteRepository(app()).add(atlas);
    await expect(postgresNoteRepository(app()).findById(atlas.id)).resolves.toEqual(atlas);
  });

  it('finds nothing for an unknown id', async () => {
    await expect(
      postgresNoteRepository(app()).findById('00000000-0000-4000-8000-000000000999'),
    ).resolves.toBeUndefined();
  });

  it('lists newest first, up to the limit', async () => {
    const notes = postgresNoteRepository(app());
    await notes.add(note(1, 'Atlas', '2026-12-15T10:00:00.000Z'));
    await notes.add(note(2, 'Boreas', '2026-12-15T11:00:00.000Z'));
    await notes.add(note(3, 'Calypso', '2026-12-15T12:00:00.000Z'));
    const listed = await notes.list(2);
    expect(listed.map((item) => item.title)).toEqual(['Calypso', 'Boreas']);
  });

  it('refuses a duplicate id (primary key)', async () => {
    const notes = postgresNoteRepository(app());
    await notes.add(note(1, 'Atlas', '2026-12-15T10:00:00.000Z'));
    await expect(notes.add(note(1, 'Again', '2026-12-15T13:00:00.000Z'))).rejects.toThrow(
      /duplicate key/,
    );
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
});
