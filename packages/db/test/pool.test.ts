import { EventEmitter } from 'node:events';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { withTransaction } from '../src/pool.ts';

// A fake pool: enough of pg.Pool for withTransaction, so release() can be observed exactly. The
// integration tests cover the same paths against a real database.

function fakePool(rollback: 'succeeds' | Error) {
  const client = Object.assign(new EventEmitter(), {
    statements: [] as string[],
    release: vi.fn<(error?: Error | boolean) => void>(),
    query: vi.fn((text: string) => {
      client.statements.push(text);
      if (text === 'ROLLBACK' && rollback !== 'succeeds') return Promise.reject(rollback);
      // pg reports the command tag of each statement, as PostgreSQL sends it.
      return Promise.resolve({ rows: [], command: text });
    }),
  });
  const pool = { connect: () => Promise.resolve(client) };
  // Test double: only connect() and the client methods above are used by withTransaction.
  return { pool: pool as unknown as pg.Pool, client };
}

describe('withTransaction', () => {
  it('returns the connection to the pool and rethrows the error itself when ROLLBACK succeeds', async () => {
    const { pool, client } = fakePool('succeeds');
    const workError = new Error('business rule violated');
    await expect(withTransaction(pool, () => Promise.reject(workError))).rejects.toBe(workError);
    expect(client.statements).toEqual(['BEGIN', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('discards the connection and reports both errors when ROLLBACK fails', async () => {
    const rollbackError = new Error('connection lost');
    const { pool, client } = fakePool(rollbackError);
    const workError = new Error('business rule violated');

    const failure: unknown = await withTransaction(pool, () => Promise.reject(workError)).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure).toMatchObject({
      message: 'transaction failed and its ROLLBACK failed',
      errors: [workError, rollbackError],
      cause: workError,
    });
    expect(client.release).toHaveBeenCalledExactlyOnceWith(rollbackError);
  });

  it('discards a connection that emitted an error while checked out, and does not crash', async () => {
    const { pool, client } = fakePool('succeeds');
    const lost = new Error('terminating connection due to administrator command');
    await withTransaction(pool, () => {
      // Without a listener, EventEmitter would throw this 'error' event.
      client.emit('error', lost);
      return Promise.resolve();
    });
    expect(client.release).toHaveBeenCalledExactlyOnceWith(lost);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('commits and returns the result when the work succeeds', async () => {
    const { pool, client } = fakePool('succeeds');
    await expect(withTransaction(pool, () => Promise.resolve(42))).resolves.toBe(42);
    expect(client.statements).toEqual(['BEGIN', 'COMMIT']);
    expect(client.release).toHaveBeenCalledExactlyOnceWith(undefined);
  });
});
