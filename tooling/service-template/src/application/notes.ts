// Application layer: use cases. They depend on the domain and on ports (interfaces) that the
// infrastructure implements; never on Express, pg or other adapters.
import { createNote, type Note } from '../domain/note.ts';

/**
 * Port for storing notes. Two implementations: PostgreSQL (infrastructure) and in memory (tests),
 * so the use cases are tested without a database.
 */
export interface NoteRepository {
  add(note: Note): Promise<void>;
  findById(id: string): Promise<Note | undefined>;
  /** Newest first. */
  list(limit: number): Promise<Note[]>;
}

export interface NoteDependencies {
  readonly notes: NoteRepository;
  readonly clock: () => Date;
  readonly newId: () => string;
}

export class NoteNotFoundError extends Error {
  constructor(id: string) {
    super(`Note ${id} does not exist.`);
    this.name = 'NoteNotFoundError';
  }
}

/**
 * The declared return type of noteUseCases (exported functions declare theirs), not a port: there is
 * one implementation, and the HTTP tests use it.
 */
export interface NoteUseCases {
  createNote(input: { readonly title: string; readonly body: string }): Promise<Note>;
  getNote(id: string): Promise<Note>;
  listNotes(limit: number): Promise<Note[]>;
}

export function noteUseCases(dependencies: NoteDependencies): NoteUseCases {
  return {
    async createNote(input) {
      const note = createNote({
        id: dependencies.newId(),
        title: input.title,
        body: input.body,
        createdAt: dependencies.clock(),
      });
      await dependencies.notes.add(note);
      return note;
    },
    async getNote(id) {
      const note = await dependencies.notes.findById(id);
      if (note === undefined) throw new NoteNotFoundError(id);
      return note;
    },
    listNotes(limit) {
      return dependencies.notes.list(limit);
    },
  };
}
