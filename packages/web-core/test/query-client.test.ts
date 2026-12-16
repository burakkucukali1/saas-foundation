import { describe, expect, it } from 'vitest';
import { getQueryClient, makeQueryClient } from '../src/query-client.ts';

describe('the query client', () => {
  it('is a new one for every server request', () => {
    // Vitest runs in Node, where TanStack Query's isServer is true.
    expect(getQueryClient()).not.toBe(getQueryClient());
  });

  it('retries a server error, never a client error', () => {
    const retry = makeQueryClient().getDefaultOptions().queries?.retry;
    const status = (code: number): Error => Object.assign(new Error('failed'), { status: code });
    if (typeof retry !== 'function') throw new Error('retry is a function');
    expect(retry(0, status(503))).toBe(true);
    expect(retry(0, new Error('network'))).toBe(true);
    expect(retry(2, status(503))).toBe(false);
    expect(retry(0, status(404))).toBe(false);
    expect(retry(0, status(403))).toBe(false);
  });
});
