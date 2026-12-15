import type { OutgoingEvent } from '../../src/application/events.ts';
import type { NoteRepository } from '../../src/application/notes.ts';
import type { Note } from '../../src/domain/note.ts';

/** Second implementation of the NoteRepository port, for tests without a database. */
export function inMemoryNoteRepository(): NoteRepository & {
  readonly stored: { readonly tenantId: string; readonly note: Note }[];
  /** The events add() would have written to the outbox, with their tenant. */
  readonly events: { readonly tenantId: string; readonly event: OutgoingEvent }[];
} {
  const stored: { readonly tenantId: string; readonly note: Note }[] = [];
  const events: { readonly tenantId: string; readonly event: OutgoingEvent }[] = [];
  const ofTenant = (tenantId: string): Note[] =>
    stored.filter((entry) => entry.tenantId === tenantId).map((entry) => entry.note);
  return {
    stored,
    events,
    add(tenantId, note, event) {
      stored.push({ tenantId, note });
      events.push({ tenantId, event });
      return Promise.resolve();
    },
    findById(tenantId, id) {
      return Promise.resolve(ofTenant(tenantId).find((note) => note.id === id));
    },
    list(tenantId, limit) {
      const newestFirst = ofTenant(tenantId).sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
      );
      return Promise.resolve(newestFirst.slice(0, limit));
    },
  };
}
