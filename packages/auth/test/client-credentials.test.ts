import { describe, expect, it } from 'vitest';
import { clientCredentialsTokens, ServiceTokenUnavailableError } from '../src/index.ts';

const ISSUER = 'https://login.example.test/realms/fictional';
const SECRET = 'fictional-client-secret';

interface Sent {
  readonly url: string;
  readonly body: URLSearchParams;
  readonly headers: Headers;
}

/** A token endpoint that answers each request with the next answer, and records what it got. */
function endpoint(answers: readonly (() => Response | Promise<Response>)[]): {
  readonly fetch: typeof fetch;
  readonly sent: Sent[];
} {
  const sent: Sent[] = [];
  const fake = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = init?.body;
    sent.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      body: body instanceof URLSearchParams ? body : new URLSearchParams(),
      headers: new Headers(init?.headers),
    });
    const answer = answers[sent.length - 1];
    if (answer === undefined) return Promise.reject(new Error('no more answers'));
    return Promise.resolve(answer());
  };
  return { fetch: fake, sent };
}

const granted =
  (token: string, expiresIn = 300) =>
  () =>
    Response.json({ access_token: token, expires_in: expiresIn, token_type: 'Bearer' });

describe('clientCredentialsTokens', () => {
  it("asks the realm's token endpoint with the client credentials grant, the secret in the body only", async () => {
    const fake = endpoint([granted('token-1')]);
    const tokens = clientCredentialsTokens({
      issuer: `${ISSUER}/`,
      clientId: 'tenancy-service',
      clientSecret: SECRET,
      fetch: fake.fetch,
    });
    expect(await tokens.token()).toBe('token-1');
    const [request] = fake.sent;
    expect(request?.url).toBe(`${ISSUER}/protocol/openid-connect/token`);
    expect(Object.fromEntries(request?.body ?? [])).toEqual({
      grant_type: 'client_credentials',
      client_id: 'tenancy-service',
      client_secret: SECRET,
    });
    expect(request?.url).not.toContain(SECRET);
    expect(request?.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
  });

  it('keeps a token until 30 s before it expires, then asks again', async () => {
    let time = 0;
    const fake = endpoint([granted('token-1'), granted('token-2')]);
    const tokens = clientCredentialsTokens({
      issuer: ISSUER,
      clientId: 'tenancy-service',
      clientSecret: SECRET,
      fetch: fake.fetch,
      now: () => time,
    });
    expect(await tokens.token()).toBe('token-1');
    time = 269_999;
    expect(await tokens.token()).toBe('token-1');
    time = 270_000;
    expect(await tokens.token()).toBe('token-2');
    expect(fake.sent).toHaveLength(2);
  });

  it('replaces a short-lived token at half its life', async () => {
    let time = 0;
    const fake = endpoint([granted('token-1', 20), granted('token-2', 20)]);
    const tokens = clientCredentialsTokens({
      issuer: ISSUER,
      clientId: 'tenancy-service',
      clientSecret: SECRET,
      fetch: fake.fetch,
      now: () => time,
    });
    await tokens.token();
    time = 9_999;
    expect(await tokens.token()).toBe('token-1');
    time = 10_000;
    expect(await tokens.token()).toBe('token-2');
  });

  it('sends one request for callers at the same time', async () => {
    let release: (() => void) | undefined;
    const fake = endpoint([
      () =>
        new Promise<Response>((resolve) => {
          release = () => {
            resolve(granted('token-1')());
          };
        }),
    ]);
    const tokens = clientCredentialsTokens({
      issuer: ISSUER,
      clientId: 'tenancy-service',
      clientSecret: SECRET,
      fetch: fake.fetch,
    });
    const both = Promise.all([tokens.token(), tokens.token()]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    release?.();
    expect(await both).toEqual(['token-1', 'token-1']);
    expect(fake.sent).toHaveLength(1);
  });

  it('fails, without the secret, on a refusal, a malformed answer or no answer; then asks again', async () => {
    const fake = endpoint([
      () => Response.json({ error: 'unauthorized_client' }, { status: 401 }),
      () => Response.json({ access_token: 'token-1', token_type: 'Bearer' }),
      () => Promise.reject(new TypeError('fetch failed')),
      granted('token-4'),
    ]);
    const tokens = clientCredentialsTokens({
      issuer: ISSUER,
      clientId: 'tenancy-service',
      clientSecret: SECRET,
      fetch: fake.fetch,
    });
    for (const reason of ['status 401', 'invalid response', 'request failed']) {
      const error: unknown = await tokens.token().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ServiceTokenUnavailableError);
      expect(String(error)).toContain(reason);
      expect(String(error)).not.toContain(SECRET);
    }
    expect(await tokens.token()).toBe('token-4');
  });

  it('refuses an answer that is not a bearer token', async () => {
    const fake = endpoint([
      () => Response.json({ access_token: 'token-1', expires_in: 300, token_type: 'DPoP' }),
    ]);
    const tokens = clientCredentialsTokens({
      issuer: ISSUER,
      clientId: 'tenancy-service',
      clientSecret: SECRET,
      fetch: fake.fetch,
    });
    await expect(tokens.token()).rejects.toThrow('invalid response');
  });
});
