// Domain layer: business rules in plain TypeScript. No framework, database or I/O imports; the
// dependency rules (.dependency-cruiser.mjs) enforce that domain code imports only domain code.

export const TITLE_MAX_LENGTH = 200;
export const BODY_MAX_LENGTH = 10_000;

export interface Note {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly createdAt: Date;
}

/** A rule of the domain was broken; the message is safe to show to the caller. */
export class NoteRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoteRuleError';
  }
}

export interface NewNote {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly createdAt: Date;
}

/** Creates a note: the title is trimmed and must not be empty; both texts have a maximum length. */
export function createNote(input: NewNote): Note {
  const title = input.title.trim();
  if (title.length === 0) throw new NoteRuleError('A note needs a title.');
  if (title.length > TITLE_MAX_LENGTH) {
    throw new NoteRuleError(`A title has at most ${String(TITLE_MAX_LENGTH)} characters.`);
  }
  if (input.body.length > BODY_MAX_LENGTH) {
    throw new NoteRuleError(`A body has at most ${String(BODY_MAX_LENGTH)} characters.`);
  }
  return { id: input.id, title, body: input.body, createdAt: input.createdAt };
}
