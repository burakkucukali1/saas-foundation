// Infrastructure layer: adapters for the application's ports. SQL with parameters only.
// Stage 5 (tenancy) replaces the pool with a tenant-scoped transaction (docs/adr/0006), so the
// signature below changes then.
import type pg from 'pg';
import type { NoteRepository } from '../application/notes.ts';
import type { Note } from '../domain/note.ts';

interface NoteRow {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly created_at: Date;
}

function toNote(row: NoteRow): Note {
  return { id: row.id, title: row.title, body: row.body, createdAt: row.created_at };
}

/** Stores notes in the service's database, through the app role's pool. */
export function postgresNoteRepository(pool: Pick<pg.Pool, 'query'>): NoteRepository {
  return {
    async add(note) {
      await pool.query('INSERT INTO notes (id, title, body, created_at) VALUES ($1, $2, $3, $4)', [
        note.id,
        note.title,
        note.body,
        note.createdAt,
      ]);
    },
    async findById(id) {
      const { rows } = await pool.query<NoteRow>(
        'SELECT id, title, body, created_at FROM notes WHERE id = $1',
        [id],
      );
      const row = rows[0];
      return row === undefined ? undefined : toNote(row);
    },
    async list(limit) {
      const { rows } = await pool.query<NoteRow>(
        'SELECT id, title, body, created_at FROM notes ORDER BY created_at DESC, id DESC LIMIT $1',
        [limit],
      );
      return rows.map(toNote);
    },
  };
}
