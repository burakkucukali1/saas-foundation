// Events this service publishes: past-tense facts about its own data (docs/adr/0012). The type names
// the service, the fact and the version; the payload schema is the contract with every consumer.
// Change a payload only compatibly (add optional fields), or publish a new version next to the old
// one. Payloads carry ids and facts, not copies of the data: consumers ask the API for more.
import { z } from 'zod';
import type { Note } from '../domain/note.ts';

export const NOTE_CREATED = '__name__.note.created.v1';

export const noteCreatedPayload = z.strictObject({ noteId: z.uuid() });

/** An event to publish together with the change it reports (through the outbox). */
export interface OutgoingEvent {
  readonly type: string;
  readonly payload: unknown;
  /** The request (or event) that caused it; consumers log it. */
  readonly correlationId: string;
  readonly occurredAt: Date;
}

/** Parsed with its schema, so what is published always matches the contract. */
export function noteCreated(note: Note, correlationId: string): OutgoingEvent {
  const payload = noteCreatedPayload.parse({ noteId: note.id });
  return { type: NOTE_CREATED, payload, correlationId, occurredAt: note.createdAt };
}
