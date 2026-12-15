import { describe, expect, it } from 'vitest';
import { NOTE_CREATED, noteCreatedPayload } from '../src/application/events.ts';
import { NoteNotFoundError, noteUseCases } from '../src/application/notes.ts';
import { createNote, NoteRuleError, TITLE_MAX_LENGTH } from '../src/domain/note.ts';
import { inMemoryNoteRepository } from './support/in-memory-note-repository.ts';

const NOW = new Date('2026-12-15T10:00:00.000Z');
const ID = '00000000-0000-4000-8000-000000000001';
const TENANT_A = '0a0a0a0a-0000-4000-8000-00000000000a';
const TENANT_B = '0b0b0b0b-0000-4000-8000-00000000000b';

describe('createNote (domain)', () => {
  it('trims the title and keeps the body', () => {
    expect(createNote({ id: ID, title: '  Atlas  ', body: 'Notes', createdAt: NOW })).toEqual({
      id: ID,
      title: 'Atlas',
      body: 'Notes',
      createdAt: NOW,
    });
  });

  it.each([
    ['   ', 'A note needs a title.'],
    ['x'.repeat(TITLE_MAX_LENGTH + 1), 'A title has at most 200 characters.'],
  ])('refuses the title %#', (title, message) => {
    expect(() => createNote({ id: ID, title, body: '', createdAt: NOW })).toThrow(
      new NoteRuleError(message),
    );
  });

  it('refuses a body over the maximum length', () => {
    expect(() =>
      createNote({ id: ID, title: 'Atlas', body: 'x'.repeat(10_001), createdAt: NOW }),
    ).toThrow('A body has at most 10000 characters.');
  });
});

describe('note use cases (application, in-memory repository)', () => {
  function setup() {
    const notes = inMemoryNoteRepository();
    let ticks = 0;
    let ids = 0;
    const useCases = noteUseCases({
      notes,
      // Each note is one second newer than the previous one.
      clock: () => new Date(NOW.getTime() + ticks++ * 1000),
      newId: () => `00000000-0000-4000-8000-00000000000${String((ids += 1))}`,
    });
    return { notes, useCases };
  }

  it('creates a note with a new id and the current time, and stores it for the tenant', async () => {
    const { notes, useCases } = setup();
    const note = await useCases.createNote(TENANT_A, { title: 'Atlas', body: '' }, 'req-1');
    expect(note).toEqual({ id: ID, title: 'Atlas', body: '', createdAt: NOW });
    expect(notes.stored).toEqual([{ tenantId: TENANT_A, note }]);
  });

  it('records the note.created event with the note and the correlation id, for the same tenant', async () => {
    const { notes, useCases } = setup();
    const note = await useCases.createNote(TENANT_A, { title: 'Atlas', body: '' }, 'req-7');
    expect(notes.events).toEqual([
      {
        tenantId: TENANT_A,
        event: {
          type: NOTE_CREATED,
          payload: { noteId: note.id },
          correlationId: 'req-7',
          occurredAt: note.createdAt,
        },
      },
    ]);
    expect(noteCreatedPayload.safeParse(notes.events[0]?.event.payload).success).toBe(true);
  });

  it('stores nothing when a rule is broken', async () => {
    const { notes, useCases } = setup();
    await expect(useCases.createNote(TENANT_A, { title: ' ', body: '' }, 'req-1')).rejects.toThrow(
      NoteRuleError,
    );
    expect(notes.stored).toEqual([]);
    expect(notes.events).toEqual([]);
  });

  it('gets a stored note and reports a missing one', async () => {
    const { useCases } = setup();
    const note = await useCases.createNote(TENANT_A, { title: 'Atlas', body: '' }, 'req-1');
    await expect(useCases.getNote(TENANT_A, note.id)).resolves.toEqual(note);
    await expect(
      useCases.getNote(TENANT_A, '00000000-0000-4000-8000-000000000009'),
    ).rejects.toThrow(NoteNotFoundError);
  });

  it('lists notes newest first, up to the limit', async () => {
    const { useCases } = setup();
    for (const title of ['first', 'second', 'third'])
      await useCases.createNote(TENANT_A, { title, body: '' }, 'req-1');
    const listed = await useCases.listNotes(TENANT_A, 2);
    expect(listed.map((note) => note.title)).toEqual(['third', 'second']);
  });

  it('keeps the notes of one tenant away from another', async () => {
    const { useCases } = setup();
    const note = await useCases.createNote(TENANT_A, { title: 'Atlas', body: '' }, 'req-1');
    await expect(useCases.getNote(TENANT_B, note.id)).rejects.toThrow(NoteNotFoundError);
    await expect(useCases.listNotes(TENANT_B, 10)).resolves.toEqual([]);
  });
});
