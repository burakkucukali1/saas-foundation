import { ApiError } from '@workspace/web-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// What the browser learns of a failed service call (docs/adr/0049): the status and the service's
// code. The service's title and detail stay on the server.

const logged = vi.hoisted((): unknown[] => []);
vi.mock('server-only', () => ({}));
vi.mock('../src/server/access-token.ts', () => ({
  NotSignedInError: class NotSignedInError extends Error {},
}));
vi.mock('../src/server/runtime.ts', () => ({
  webRuntime: () => Promise.resolve({ logger: { error: (entry: unknown) => logged.push(entry) } }),
}));

const { failure } = await import('../src/server/route-responses.ts');

const inside = { title: 'Inside', detail: 'fictional internal detail' };

beforeEach(() => {
  logged.length = 0;
});

describe('the answer to a failed service call', () => {
  it.each([403, 404, 409, 422, 429])(
    'passes status %d and its code on, and nothing else of the service’s problem',
    async (status) => {
      const answer = await failure(new ApiError(status, { ...inside, code: 'some-code' }));
      expect(answer.status).toBe(status);
      expect(answer.headers.get('content-type')).toBe('application/problem+json');
      const body: unknown = await answer.json();
      expect(body).toEqual({ title: expect.any(String) as unknown, status, code: 'some-code' });
      expect(JSON.stringify(body)).not.toMatch(/Inside|internal detail/);
      const uncoded = await failure(new ApiError(status, inside));
      expect(await uncoded.json()).not.toHaveProperty('code');
      expect(logged).toEqual([]);
    },
  );

  it('answers 401 as signed out, whatever the service said', async () => {
    const answer = await failure(new ApiError(401, { ...inside, code: 'some-code' }));
    expect(await answer.json()).toEqual({ title: 'Not signed in', status: 401 });
  });

  it('answers any other failure with 502, and logs only its kind', async () => {
    const answer = await failure(new ApiError(500, inside));
    expect(answer.status).toBe(502);
    expect(JSON.stringify(await answer.json())).not.toContain('internal detail');
    expect((await failure(new Error('fictional internal detail'))).status).toBe(502);
    expect(logged).toEqual([
      { error: 'ApiError', status: 500 },
      { error: 'Error', status: undefined },
    ]);
  });
});
