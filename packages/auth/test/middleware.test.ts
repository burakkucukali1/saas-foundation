import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHttpApp } from '@workspace/http';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bearerToken,
  InvalidTokenError,
  KeysUnavailableError,
  principalOf,
  requireAuthentication,
  type AccessTokenVerifier,
} from '../src/index.ts';

const logs: string[] = [];
const logger = createLogger({
  name: 'auth-test',
  destination: { write: (line: string) => logs.push(line) },
});

/** Accepts exactly one fictional token; 'keys-down' finds no keys; everything else is expired. */
const verifier: AccessTokenVerifier = {
  verify: (token) =>
    token === 'keys-down'
      ? Promise.reject(new KeysUnavailableError(new TypeError('fetch failed')))
      : token === 'good-token'
        ? Promise.resolve({
            subject: 'user-1',
            username: 'alice',
            clientId: 'web',
            sessionId: undefined,
            expiresAt: new Date('2026-12-15T12:05:00.000Z'),
          })
        : Promise.reject(new InvalidTokenError('expired')),
};

let server: Server;
let base: string;

beforeAll(async () => {
  const app = createHttpApp({
    logger,
    routes: (router) => {
      router.use('/private', requireAuthentication(verifier, logger));
      router.get('/private/me', (_request, response) => {
        response.json({ subject: principalOf(response).subject });
      });
      router.get('/public', (_request, response) => {
        response.json({ ok: true });
      });
    },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('requireAuthentication', () => {
  it('lets a valid bearer token through and exposes the caller', async () => {
    const response = await fetch(`${base}/private/me`, {
      headers: { authorization: 'Bearer good-token' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ subject: 'user-1' });
    expect(logs.join('')).not.toContain('good-token');
  });

  it('answers 401 with a Bearer challenge when there is no token', async () => {
    const response = await fetch(`${base}/private/me`);
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
    expect(response.headers.get('content-type')).toContain('application/problem+json');
  });

  it('answers 401 invalid_token without the reason, and logs the reason but never the token', async () => {
    const response = await fetch(`${base}/private/me`, {
      headers: { authorization: 'Bearer secret-looking-token' },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"');
    expect(JSON.stringify(await response.json())).not.toContain('expired');
    const joined = logs.join('');
    expect(joined).toContain('"reason":"expired"');
    expect(joined).not.toContain('secret-looking-token');
  });

  it('answers 503 without a challenge when the issuer keys are unavailable, and logs it', async () => {
    const response = await fetch(`${base}/private/me`, {
      headers: { authorization: 'Bearer keys-down' },
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('www-authenticate')).toBeNull();
    expect(logs.join('')).toContain('access token keys unavailable');
  });

  it('leaves routes it does not guard alone', async () => {
    expect((await fetch(`${base}/public`)).status).toBe(200);
  });
});

describe('bearerToken', () => {
  it.each([
    ['Bearer abc.def-ghi_jkl', 'abc.def-ghi_jkl'],
    ['bearer abc', 'abc'],
    ['Basic abc', undefined],
    ['Bearer', undefined],
    ['Bearer a b', undefined],
    [undefined, undefined],
  ])('reads %j as %j', (header, expected) => {
    expect(bearerToken(header)).toBe(expected);
  });
});

describe('principalOf', () => {
  it('fails loudly on a route without requireAuthentication', () => {
    expect(() => principalOf({ locals: {} } as never)).toThrow('without requireAuthentication');
  });
});
