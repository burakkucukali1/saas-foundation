import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiError, apiPath, createApiClient } from '../src/api-client.ts';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function fakeFetch(response: () => Response): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: (input, init) => {
      calls.push({
        url: input instanceof Request ? input.url : input.toString(),
        init: init ?? {},
      });
      return Promise.resolve(response());
    },
  };
}

const json = (body: unknown, status = 200, type = 'application/json'): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });

const tenant = z.object({ slug: z.string(), name: z.string() });

describe('the API client', () => {
  it('parses a response with its schema and sends the configured headers', async () => {
    const fake = fakeFetch(() => json({ slug: 'north', name: 'North', extra: 1 }));
    const client = createApiClient({
      baseUrl: 'http://tenancy.internal:3000/api/',
      headers: () => Promise.resolve({ authorization: 'Bearer placeholder' }),
      fetch: fake.fetch,
    });
    expect(await client.get('/tenants/north', tenant)).toEqual({ slug: 'north', name: 'North' });
    expect(fake.calls[0]?.url).toBe('http://tenancy.internal:3000/api/tenants/north');
    expect(fake.calls[0]?.init.headers).toMatchObject({ authorization: 'Bearer placeholder' });
    expect(fake.calls[0]?.init.redirect).toBe('error');
    expect(fake.calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('refuses a body that does not match the schema, as a 502', async () => {
    const client = createApiClient({
      baseUrl: 'http://x.test',
      fetch: fakeFetch(() => json({ slug: 3 })).fetch,
    });
    await expect(client.get('/tenants/north', tenant)).rejects.toMatchObject({
      name: 'ApiError',
      status: 502,
    });
  });

  it('turns an error status into an ApiError with the problem it can parse', async () => {
    const client = createApiClient({
      baseUrl: 'http://x.test',
      fetch: fakeFetch(() =>
        json({ title: 'Not found', detail: 'No such tenant' }, 404, 'application/problem+json'),
      ).fetch,
    });
    const error = await client.get('/tenants/west', tenant).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, problem: { title: 'Not found' } });
  });

  it.each([
    ['plan-limit', 'plan-limit'],
    ['<b>Not a code</b>', undefined],
    [409, undefined],
  ])('reads the problem code %j as %j, and keeps the rest of the problem', async (code, read) => {
    const client = createApiClient({
      baseUrl: 'http://x.test',
      fetch: fakeFetch(() => json({ title: 'Conflict', code }, 409, 'application/problem+json'))
        .fetch,
    });
    const error = await client.get('/x', tenant).catch((caught: unknown) => caught);
    if (!(error instanceof ApiError)) throw new Error('not an ApiError');
    expect(error.problem?.title).toBe('Conflict');
    expect(error.problem?.code).toBe(read);
  });

  it('keeps a non-JSON error body out of the error', async () => {
    const client = createApiClient({
      baseUrl: 'http://x.test',
      fetch: fakeFetch(() => new Response('<html>internal trace</html>', { status: 500 })).fetch,
    });
    const error = await client.get('/x', tenant).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 500, problem: undefined });
    expect(String(error)).not.toContain('internal trace');
  });

  it('sends a JSON body and returns nothing without a schema', async () => {
    const fake = fakeFetch(() => new Response(null, { status: 204 }));
    const client = createApiClient({ baseUrl: 'http://x.test', fetch: fake.fetch });
    expect(await client.request('POST', '/roles', { body: { name: 'Editors' } })).toBeUndefined();
    expect(fake.calls[0]?.init).toMatchObject({ method: 'POST', body: '{"name":"Editors"}' });
    expect(fake.calls[0]?.init.headers).toMatchObject({ 'content-type': 'application/json' });
  });

  it('sends a PUT with its JSON body and parses the answer', async () => {
    const fake = fakeFetch(() => json({ slug: 'north', name: 'North' }));
    const client = createApiClient({ baseUrl: 'http://x.test', fetch: fake.fetch });
    expect(
      await client.request('PUT', '/subscription', { body: { locale: 'en' }, schema: tenant }),
    ).toEqual({ slug: 'north', name: 'North' });
    expect(fake.calls[0]?.init).toMatchObject({ method: 'PUT', body: '{"locale":"en"}' });
    expect(fake.calls[0]?.init.headers).toMatchObject({ 'content-type': 'application/json' });
  });

  it('sends a DELETE without a body or content type', async () => {
    const fake = fakeFetch(() => new Response(null, { status: 204 }));
    const client = createApiClient({ baseUrl: 'http://x.test', fetch: fake.fetch });
    expect(await client.request('DELETE', '/roles/r1')).toBeUndefined();
    expect(fake.calls[0]?.init.method).toBe('DELETE');
    expect(fake.calls[0]?.init.body).toBeUndefined();
    expect(fake.calls[0]?.init.headers).not.toHaveProperty('content-type');
  });

  it('refuses a path that could leave the base URL', async () => {
    const client = createApiClient({
      baseUrl: 'http://x.test',
      fetch: fakeFetch(() => json({})).fetch,
    });
    await expect(client.get('//evil.test/x', tenant)).rejects.toThrow('single slash');
    await expect(client.get('https://evil.test/x', tenant)).rejects.toThrow('single slash');
  });
});

describe('apiPath', () => {
  it('encodes every interpolated value as one path segment', () => {
    expect(apiPath`/tenants/${'a/../b?c'}/roles`).toBe('/tenants/a%2F..%2Fb%3Fc/roles');
  });

  it.each(['', '.', '..'])('refuses %j, which a URL would resolve into another path', (value) => {
    expect(() => apiPath`/v1/tenants/${value}/roles`).toThrow('non-empty segment');
  });
});
