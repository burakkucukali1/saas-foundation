import type { OutgoingEvent } from '../../src/application/events.ts';
import { TenantUnavailableError, type NoteRepository } from '../../src/application/notes.ts';
import type { Note } from '../../src/domain/note.ts';

/** Second implementation of the NoteRepository port, for tests without a database. */
export function inMemoryNoteRepository(): NoteRepository & {
  readonly stored: { readonly tenantId: string; readonly note: Note }[];
  /** The events add() would have written to the outbox, with their tenant. */
  readonly events: { readonly tenantId: string; readonly event: OutgoingEvent }[];
  /** Tenants whose data cannot be reached yet: every method throws TenantUnavailableError. */
  readonly unavailable: Set<string>;
} {
  const stored: { readonly tenantId: string; readonly note: Note }[] = [];
  const unavailable = new Set<string>();
  const reachable = (tenantId: string): Promise<void> =>
    unavailable.has(tenantId) ? Promise.reject(new TenantUnavailableError()) : Promise.resolve();
  const events: { readonly tenantId: string; readonly event: OutgoingEvent }[] = [];
  const ofTenant = (tenantId: string): Note[] =>
    stored.filter((entry) => entry.tenantId === tenantId).map((entry) => entry.note);
  return {
    stored,
    events,
    unavailable,
    async add(tenantId, note, event) {
      await reachable(tenantId);
      stored.push({ tenantId, note });
      events.push({ tenantId, event });
    },
    async findById(tenantId, id) {
      await reachable(tenantId);
      return ofTenant(tenantId).find((note) => note.id === id);
    },
    async list(tenantId, limit) {
      await reachable(tenantId);
      const newestFirst = ofTenant(tenantId).sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
      );
      return newestFirst.slice(0, limit);
    },
  };
}
