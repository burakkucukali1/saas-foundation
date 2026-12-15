import type { NoteRepository } from '../../src/application/notes.ts';
import type { Note } from '../../src/domain/note.ts';

/** Second implementation of the NoteRepository port, for tests without a database. */
export function inMemoryNoteRepository(): NoteRepository & { readonly stored: Note[] } {
  const stored: Note[] = [];
  return {
    stored,
    add(note) {
      stored.push(note);
      return Promise.resolve();
    },
    findById(id) {
      return Promise.resolve(stored.find((note) => note.id === id));
    },
    list(limit) {
      const newestFirst = [...stored].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
      );
      return Promise.resolve(newestFirst.slice(0, limit));
    },
  };
}
