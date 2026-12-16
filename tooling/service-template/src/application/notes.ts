// Application layer: use cases. They depend on the domain and on ports (interfaces) that the
// infrastructure implements; never on Express, pg or other adapters.
import { createNote, type Note } from '../domain/note.ts';
import { noteCreated, type OutgoingEvent } from './events.ts';

/**
 * Port for storing notes. Two implementations: PostgreSQL (infrastructure) and in memory (tests),
 * so the use cases are tested without a database. Every method is scoped to one tenant: an
 * implementation must never return or change another tenant's notes (docs/adr/0010). Each method
 * throws TenantUnavailableError for a tenant whose data it cannot reach yet.
 */
export interface NoteRepository {
  /**
   * Stores the note and the event that reports it in one transaction: both or neither, so the event
   * is published exactly when the note exists (transactional outbox, docs/adr/0012).
   */
  add(tenantId: string, note: Note, event: OutgoingEvent): Promise<void>;
  findById(tenantId: string, id: string): Promise<Note | undefined>;
  /** Newest first. */
  list(tenantId: string, limit: number): Promise<Note[]>;
}

export interface NoteDependencies {
  readonly notes: NoteRepository;
  readonly clock: () => Date;
  readonly newId: () => string;
}

/**
 * The tenant's data cannot be reached here: the service has not learned yet where the tenant lives
 * (it is still being provisioned, docs/adr/0015). Retrying later helps.
 */
export class TenantUnavailableError extends Error {
  constructor() {
    super('The tenant is not available yet.');
    this.name = 'TenantUnavailableError';
  }
}

export class NoteNotFoundError extends Error {
  constructor(id: string) {
    super(`Note ${id} does not exist.`);
    this.name = 'NoteNotFoundError';
  }
}

/**
 * The declared return type of noteUseCases (exported functions declare theirs), not a port: there is
 * one implementation, and the HTTP tests use it. `tenantId` is the tenant the server resolved for
 * the request, never a value it has not checked.
 */
export interface NoteUseCases {
  /** Publishes `<service>.note.created.v1` with the request's correlation id. */
  createNote(
    tenantId: string,
    input: { readonly title: string; readonly body: string },
    correlationId: string,
  ): Promise<Note>;
  getNote(tenantId: string, id: string): Promise<Note>;
  listNotes(tenantId: string, limit: number): Promise<Note[]>;
}

export function noteUseCases(dependencies: NoteDependencies): NoteUseCases {
  return {
    async createNote(tenantId, input, correlationId) {
      const note = createNote({
        id: dependencies.newId(),
        title: input.title,
        body: input.body,
        createdAt: dependencies.clock(),
      });
      await dependencies.notes.add(tenantId, note, noteCreated(note, correlationId));
      return note;
    },
    async getNote(tenantId, id) {
      const note = await dependencies.notes.findById(tenantId, id);
      if (note === undefined) throw new NoteNotFoundError(id);
      return note;
    },
    listNotes(tenantId, limit) {
      return dependencies.notes.list(tenantId, limit);
    },
  };
}
