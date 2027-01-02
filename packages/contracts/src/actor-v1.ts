// Who made a change that an event reports (docs/adr/0066): part of the payloads of the events that
// name it. A change that is not backwards compatible is a new version next to this one.
import { z } from 'zod';
import { subjectSchema } from './access-v1.ts';

export const actorSchema = z.discriminatedUnion('kind', [
  /** A user, by the verified token of their request. */
  z.strictObject({ kind: z.literal('user'), subject: subjectSchema }),
  /** An operator (docs/adr/0038), by the name their own events give. */
  z.strictObject({ kind: z.literal('operator'), operator: subjectSchema }),
  /** Nobody: the payment provider reported it, or a rule of the system did it. */
  z.strictObject({ kind: z.literal('system') }),
]);

export type Actor = z.infer<typeof actorSchema>;
