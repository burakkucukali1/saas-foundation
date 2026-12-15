import type { Request } from 'express';
import type { z } from 'zod';
import { HttpProblem, type FieldProblem } from './problem.ts';
import { assertStrictSchema } from './strictness.ts';

function toFieldProblems(error: z.ZodError): FieldProblem[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

/**
 * Validates the JSON request body against a strict schema (`z.strictObject` at every level), so
 * unknown fields are rejected. A schema that is not strict is a programming error (500).
 * Throws HttpProblem 415 for a non-JSON body and 400 with field problems for an invalid one.
 */
export function parseBody<Schema extends z.ZodType>(
  schema: Schema,
  request: Request,
): z.output<Schema> {
  assertStrictSchema(schema);
  if (request.is('application/json') !== 'application/json') {
    throw new HttpProblem(415, { detail: 'Send the request body as application/json.' });
  }
  const result = schema.safeParse(request.body);
  if (!result.success) {
    throw new HttpProblem(400, {
      detail: 'The request body is invalid.',
      errors: toFieldProblems(result.error),
    });
  }
  return result.data;
}

/** Validates the query string with the same rules as parseBody; unknown parameters are rejected. */
export function parseQuery<Schema extends z.ZodType>(
  schema: Schema,
  request: Request,
): z.output<Schema> {
  assertStrictSchema(schema);
  const result = schema.safeParse(request.query);
  if (!result.success) {
    throw new HttpProblem(400, {
      detail: 'The query parameters are invalid.',
      errors: toFieldProblems(result.error),
    });
  }
  return result.data;
}

/** Validates the path parameters with the same rules as parseBody. */
export function parseParams<Schema extends z.ZodType>(
  schema: Schema,
  request: Request,
): z.output<Schema> {
  assertStrictSchema(schema);
  const result = schema.safeParse(request.params);
  if (!result.success) {
    throw new HttpProblem(400, {
      detail: 'The path parameters are invalid.',
      errors: toFieldProblems(result.error),
    });
  }
  return result.data;
}
