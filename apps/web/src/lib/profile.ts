import { z } from 'zod';
import { EMAIL_LOCALES } from './tenant-schemas.ts';

// A user's profile (docs/adr/0050). Keycloak keeps it, with a first and a last name; the app shows and
// edits one full name.

/** Keycloak accepts 255 characters for each of the two names; the full name is one field of the form. */
export const FULL_NAME_MAX = 200;

/**
 * Characters Keycloak refuses in a name, and the bidirectional controls that would reorder the text
 * around it. Keycloak decides: a character only it refuses is reported by its answer.
 */
const REFUSED_IN_NAMES = /[<>&"$%!#?§*~/\\|^=[\]{}()\p{Cc}\u202a-\u202e\u2066-\u2069]/u;

/** A full name as it is stored: no spaces around it, one between its parts. */
export function normalizeName(name: string): string {
  return name.trim().replace(/\s+/gu, ' ');
}

export type NameProblem = 'empty' | 'long' | 'characters';

/** What is wrong with a full name, for the message next to its field. */
export function nameProblem(name: string): NameProblem | undefined {
  const value = normalizeName(name);
  if (value === '') return 'empty';
  if (value.length > FULL_NAME_MAX) return 'long';
  return REFUSED_IN_NAMES.test(value) ? 'characters' : undefined;
}

export interface NameParts {
  readonly firstName: string;
  readonly lastName: string;
}

/** Splits a full name at its last space; a single name is a first name without a last one. */
export function splitName(fullName: string): NameParts {
  const name = normalizeName(fullName);
  const space = name.lastIndexOf(' ');
  if (space === -1) return { firstName: name, lastName: '' };
  return { firstName: name.slice(0, space), lastName: name.slice(space + 1) };
}

export function joinName(firstName: string | undefined, lastName: string | undefined): string {
  return normalizeName(`${firstName ?? ''} ${lastName ?? ''}`);
}

/** What the browser may send to change the profile: never the email address or the username. */
export const profileUpdateSchema = z.strictObject({
  name: z
    .string()
    .max(1000)
    .transform(normalizeName)
    .refine((name) => nameProblem(name) === undefined),
});

/** What the browser may send to get the password email: its language only. */
export const passwordResetRequestSchema = z.strictObject({ locale: z.enum(EMAIL_LOCALES) });

export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;
export type PasswordResetRequest = z.infer<typeof passwordResetRequestSchema>;

/** The profile as the pages and the browser get it. */
export const profileSchema = z.object({
  username: z.string(),
  name: z.string(),
  email: z.string().optional(),
  emailVerified: z.boolean(),
});
export type Profile = z.infer<typeof profileSchema>;
