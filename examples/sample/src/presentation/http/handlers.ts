// Presentation layer: translates HTTP to use cases and back. registerOperations has already parsed
// params, query and body with the schemas in operations.ts, the same ones openapi.json publishes.
import { randomUUID } from 'node:crypto';
import { getRequestContext, HttpProblem, type OperationHandlers } from '@workspace/http';
import type { z } from 'zod';
import {
  NoteNotFoundError,
  TenantUnavailableError,
  type NoteUseCases,
} from '../../application/notes.ts';
import { NoteRuleError, type Note } from '../../domain/note.ts';
import type { noteOperations, noteSchema } from './operations.ts';

function toJson(note: Note): z.input<typeof noteSchema> {
  return { ...note, createdAt: note.createdAt.toISOString() };
}

/** Maps errors of the inner layers to problem responses; anything else stays a 500. */
function toHttpProblem(error: unknown): unknown {
  if (error instanceof NoteRuleError) return new HttpProblem(422, { detail: error.message });
  if (error instanceof NoteNotFoundError) return new HttpProblem(404);
  if (error instanceof TenantUnavailableError) {
    return new HttpProblem(503, { detail: 'The tenant is not available yet. Try again later.' });
  }
  return error;
}

/** The request id (x-request-id) correlates the request with the events it causes. */
function correlationId(): string {
  return getRequestContext()?.requestId ?? randomUUID();
}

export function noteHandlers(notes: NoteUseCases): OperationHandlers<typeof noteOperations> {
  return {
    createNote: async ({ params, body }, _request, response) => {
      const note = await notes
        .createNote(params.tenantId, body, correlationId())
        .catch((error: unknown) => {
          throw toHttpProblem(error);
        });
      response
        .status(201)
        .location(`/tenants/${params.tenantId}/notes/${note.id}`)
        .json(toJson(note));
    },
    getNote: async ({ params }, _request, response) => {
      const note = await notes.getNote(params.tenantId, params.noteId).catch((error: unknown) => {
        throw toHttpProblem(error);
      });
      response.json(toJson(note));
    },
    listNotes: async ({ params, query }, _request, response) => {
      const items = await notes.listNotes(params.tenantId, query.limit).catch((error: unknown) => {
        throw toHttpProblem(error);
      });
      response.json({ items: items.map(toJson) });
    },
  };
}
