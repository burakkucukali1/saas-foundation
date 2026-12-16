// The HTTP contract: one entry per operation, used for the routes and for openapi.json.
// Deny by default (docs/adr/0013): every operation requires a valid access token (Bearer, from
// Keycloak; docs/adr/0009) and names the permission it needs. The access service decides whether the
// caller holds it in the tenant of the path, for the resource of `resource` when given; the database
// keeps tenants apart as well (row-level security, docs/adr/0010). Permissions are defined in the
// catalog of @workspace/contracts (`<service>.<resource>.<action>`): add new ones there first.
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

/** Every note belongs to one tenant; its id leads the path (docs/adr/0010). */
export const tenantParams = z.strictObject({ tenantId: z.uuid() });

export const noteParams = z.strictObject({ tenantId: z.uuid(), noteId: z.uuid() });

export const listNotesQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const noteOperations = [
  {
    operationId: 'createNote',
    method: 'post',
    path: '/tenants/:tenantId/notes',
    summary: 'Create a note',
    params: tenantParams,
    body: createNoteBody,
    responses: { 201: { description: 'The created note', schema: noteSchema } },
    problems: [422],
    permission: '__name__.notes.write',
  },
  {
    operationId: 'getNote',
    method: 'get',
    path: '/tenants/:tenantId/notes/:noteId',
    summary: 'Get a note',
    params: noteParams,
    responses: { 200: { description: 'The note', schema: noteSchema } },
    problems: [404],
    permission: '__name__.notes.read',
    // A reader of the whole tenant, or of this one note.
    resource: { type: 'note', param: 'noteId' },
  },
  {
    operationId: 'listNotes',
    method: 'get',
    path: '/tenants/:tenantId/notes',
    summary: 'List notes, newest first',
    params: tenantParams,
    query: listNotesQuery,
    responses: {
      200: { description: 'The notes', schema: z.strictObject({ items: z.array(noteSchema) }) },
    },
    permission: '__name__.notes.read',
  },
] as const satisfies readonly ApiOperation[];
