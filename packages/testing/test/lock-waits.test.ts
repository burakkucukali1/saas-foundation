import { describe, expect, it } from 'vitest';
import { backendPid, untilBlockedBy, type Queryable } from '../src/lock-waits.ts';

/** Answers each query with the next of these process ids, then with the last one again. */
function answering(...answers: (number | undefined)[]): Queryable {
  return {
    query: () => {
      const pid = answers.length > 1 ? answers.shift() : answers[0];
      return Promise.resolve({ rows: pid === undefined ? [] : [{ pid }] });
    },
  };
}
const never = new Promise<never>(() => undefined);

describe('waiting for a lock wait', () => {
  it('gives the process id of the session that waits, as soon as one does', async () => {
    await expect(untilBlockedBy(answering(undefined, undefined, 42), 7, never)).resolves.toBe(42);
  });

  it('fails when the work finished without waiting, and with its own error when it failed', async () => {
    await expect(untilBlockedBy(answering(undefined), 7, Promise.resolve())).rejects.toThrow(
      'without waiting',
    );
    await expect(
      untilBlockedBy(answering(undefined), 7, Promise.reject(new Error('no connection'))),
    ).rejects.toThrow('no connection');
  });

  it('fails when nothing ever waits', async () => {
    await expect(untilBlockedBy(answering(undefined), 7, never, 50)).rejects.toThrow('ever waited');
  });

  it('reads a session’s own process id', async () => {
    await expect(backendPid(answering(7))).resolves.toBe(7);
    await expect(backendPid(answering(undefined))).rejects.toThrow('no process id');
  });
});
