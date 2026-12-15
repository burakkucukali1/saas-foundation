// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// NO AUTHENTICATION OR AUTHORIZATION YET: every operation is open to anyone who can reach the
// service. Do not expose a generated service before the access stage adds deny-by-default checks.
import type { ApiInfo, ApiOperation } from '@workspace/http';
import { z } from 'zod';
import { BODY_MAX_LENGTH, TITLE_MAX_LENGTH } from '../../domain/note.ts';

export const API_INFO: ApiInfo = {
  title: '__name__ service',
  version: '0.1.0',
  description: 'Generated from the service template. Replace the notes slice with your own.',
};

export const noteSchema = z.strictObject({
  id: z.uuid(),
  title: z.string().max(TITLE_MAX_LENGTH),
  body: z.string().max(BODY_MAX_LENGTH),
  createdAt: z.iso.datetime(),
});

// PostgreSQL text cannot store NUL characters; refuse them here (400) instead of failing on insert.
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes('\u0000'), 'must not contain NUL characters');

export const createNoteBody = z.strictObject({
  title: text(TITLE_MAX_LENGTH).min(1),
  body: text(BODY_MAX_LENGTH).default(''),
});

export const noteParams = z.strictObject({ noteId: z.uuid() });

export const listNotesQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const noteOperations = [
  {
    operationId: 'createNote',
    method: 'post',
    path: '/notes',
    summary: 'Create a note',
    body: createNoteBody,
    responses: { 201: { description: 'The created note', schema: noteSchema } },
    problems: [422],
  },
  {
    operationId: 'getNote',
    method: 'get',
    path: '/notes/:noteId',
    summary: 'Get a note',
    params: noteParams,
    responses: { 200: { description: 'The note', schema: noteSchema } },
    problems: [404],
  },
  {
    operationId: 'listNotes',
    method: 'get',
    path: '/notes',
    summary: 'List notes, newest first',
    query: listNotesQuery,
    responses: {
      200: { description: 'The notes', schema: z.strictObject({ items: z.array(noteSchema) }) },
    },
  },
] as const satisfies readonly ApiOperation[];
