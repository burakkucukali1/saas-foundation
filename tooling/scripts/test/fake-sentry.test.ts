import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeSentry, type FakeSentry } from '../src/web/fake-sentry.ts';

let fake: FakeSentry;

beforeAll(async () => {
  fake = await startFakeSentry();
});

afterAll(async () => {
  await fake.close();
});

async function received(): Promise<string[]> {
  const response = await fetch(fake.receivedUrl);
  return ((await response.json()) as { envelopes: string[] }).envelopes;
}

describe('the fake Sentry of the end-to-end tests', () => {
  it('has a DSN on this machine: key, 127.0.0.1 and a project id', () => {
    // The shape @workspace/error-reporting accepts over plain http (its isDsn).
    expect(fake.dsn).toMatch(/^http:\/\/[A-Za-z0-9]+@127\.0\.0\.1:\d+\/\d+$/);
  });

  it('keeps the envelopes it receives, plain or gzipped, for the tests to read', async () => {
    const url = new URL(fake.dsn);
    const endpoint = `http://${url.host}/api/1/envelope/?sentry_key=e2e`;
    expect((await fetch(endpoint, { method: 'POST', body: 'plain-envelope' })).status).toBe(200);
    const gzipped = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-encoding': 'gzip' },
      body: gzipSync('gzipped-envelope'),
    });
    expect(gzipped.status).toBe(200);
    expect(gzipped.headers.get('access-control-allow-origin')).toBe('*');
    expect(await received()).toEqual(['plain-envelope', 'gzipped-envelope']);
  });

  it('accepts nothing else', async () => {
    const url = new URL(fake.dsn);
    expect(
      (await fetch(`http://${url.host}/elsewhere`, { method: 'POST', body: 'x' })).status,
    ).toBe(404);
    expect(await received()).not.toContain('x');
  });

  it('refuses broken, oversized and zip-bomb bodies, and keeps running', async () => {
    const url = new URL(fake.dsn);
    const endpoint = `http://${url.host}/api/1/envelope/`;
    const before = await received();
    const broken = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-encoding': 'gzip' },
      body: 'not gzip at all',
    });
    expect(broken.status).toBe(400);
    const bomb = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-encoding': 'gzip' },
      body: gzipSync(Buffer.alloc(2 * 1024 * 1024)),
    });
    expect(bomb.status).toBe(400);
    const large = await fetch(endpoint, { method: 'POST', body: Buffer.alloc(2 * 1024 * 1024) });
    expect(large.status).toBe(413);
    expect(await received()).toEqual(before);
  });

  it('lets no web page read what it received', async () => {
    const response = await fetch(fake.receivedUrl, {
      headers: { origin: 'https://elsewhere.example.test' },
    });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});
