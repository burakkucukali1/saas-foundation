import {
  createLocalJWKSet,
  errors,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
} from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createAccessTokenVerifier,
  InvalidTokenError,
  KeysUnavailableError,
  type AccessTokenVerifier,
} from '../src/index.ts';

// The verifier against keys made here: every way a token can be wrong. test-integration/ repeats the
// important ones with tokens from a real Keycloak.

const ISSUER = 'http://keycloak.test/realms/fictional';
const AUDIENCE = 'api';
const NOW = new Date('2026-12-15T12:00:00.000Z');
const nowSeconds = Math.floor(NOW.getTime() / 1000);

let realmKey: CryptoKey;
let otherKey: CryptoKey;
let verifier: AccessTokenVerifier;
let realmKeys: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const realm = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  realmKey = realm.privateKey;
  otherKey = other.privateKey;
  const jwk = { ...(await exportJWK(realm.publicKey)), kid: 'realm-key', alg: 'RS256', use: 'sig' };
  realmKeys = createLocalJWKSet({ keys: [jwk] });
  verifier = createAccessTokenVerifier({
    issuer: ISSUER,
    audience: AUDIENCE,
    keys: realmKeys,
    now: () => NOW,
  });
});

interface TokenOptions {
  readonly claims?: Record<string, unknown>;
  readonly key?: CryptoKey;
  readonly kid?: string;
}

function token({
  claims = {},
  key = realmKey,
  kid = 'realm-key',
}: TokenOptions = {}): Promise<string> {
  return new SignJWT({
    iss: ISSUER,
    aud: ['account', AUDIENCE],
    sub: '00000000-0000-4000-8000-0000000000a1',
    azp: 'web',
    typ: 'Bearer',
    sid: 'fictional-session',
    preferred_username: 'alice',
    iat: nowSeconds - 10,
    exp: nowSeconds + 290,
    ...claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
    .sign(key);
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof InvalidTokenError) return error.reason;
    throw error;
  }
  return 'accepted';
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

describe('createAccessTokenVerifier', () => {
  it('accepts a token of the realm for the audience and returns the caller', async () => {
    await expect(verifier.verify(await token())).resolves.toEqual({
      subject: '00000000-0000-4000-8000-0000000000a1',
      username: 'alice',
      clientId: 'web',
      sessionId: 'fictional-session',
      expiresAt: new Date((nowSeconds + 290) * 1000),
    });
  });

  it('returns the email address only when it is verified and well formed', async () => {
    const verified = { email: 'alice@example.test', email_verified: true };
    await expect(verifier.verify(await token({ claims: verified }))).resolves.toMatchObject({
      email: 'alice@example.test',
    });
    for (const claims of [
      { email: 'alice@example.test', email_verified: false },
      { email: 'alice@example.test' },
      { email: 'alice@example.test', email_verified: 'true' },
      { email: 'not an address', email_verified: true },
      { email: 42, email_verified: true },
      { email_verified: true },
    ]) {
      const principal = await verifier.verify(await token({ claims }));
      expect(principal, JSON.stringify(claims)).not.toHaveProperty('email');
    }
  });

  it.each([
    ['expired', { exp: nowSeconds - 1 }],
    ['not-yet-valid', { nbf: nowSeconds + 60 }],
    ['issuer', { iss: 'http://keycloak.test/realms/other' }],
    ['audience', { aud: 'account' }],
    ['audience', { aud: undefined }],
    ['issuer', { iss: undefined }],
    ['claims', { typ: 'ID' }],
    ['claims', { sub: undefined }],
    ['claims', { exp: undefined }],
    ['claims', { iat: undefined }],
    ['claims', { azp: undefined }],
  ])('refuses a token with reason %s for claims %j', async (expected, claims) => {
    expect(await reason(verifier.verify(await token({ claims })))).toBe(expected);
  });

  it('refuses a token signed by another key', async () => {
    expect(await reason(verifier.verify(await token({ key: otherKey })))).toBe('signature');
    expect(await reason(verifier.verify(await token({ key: otherKey, kid: 'unknown' })))).toBe(
      'signature',
    );
  });

  it('refuses a token whose payload was changed after signing', async () => {
    const [header, , signature] = (await token()).split('.');
    const forged = encode({ iss: ISSUER, aud: AUDIENCE, sub: 'admin', exp: nowSeconds + 600 });
    expect(await reason(verifier.verify(`${header}.${forged}.${signature}`))).toBe('signature');
  });

  it('refuses an unsigned token (alg none)', async () => {
    const [, payload] = (await token()).split('.');
    const unsigned = `${encode({ alg: 'none', typ: 'JWT' })}.${payload}.`;
    expect(await reason(verifier.verify(unsigned))).toBe('algorithm');
  });

  it('refuses an HMAC-signed token, even with the public key as the secret', async () => {
    const hmac = await new SignJWT({
      iss: ISSUER,
      aud: AUDIENCE,
      sub: 'x',
      typ: 'Bearer',
      azp: 'web',
    })
      .setProtectedHeader({ alg: 'HS256', kid: 'realm-key' })
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + 60)
      .sign(new TextEncoder().encode('fictional-shared-secret-of-sufficient-length'));
    expect(await reason(verifier.verify(hmac))).toBe('algorithm');
  });

  it.each(['RS512', 'PS256', 'ES256'] as const)(
    'refuses a token signed with %s: RS256 is the only algorithm',
    async (alg) => {
      const { privateKey } = await generateKeyPair(alg);
      const signed = await new SignJWT({
        iss: ISSUER,
        aud: AUDIENCE,
        sub: 'x',
        typ: 'Bearer',
        azp: 'web',
        iat: nowSeconds,
        exp: nowSeconds + 60,
      })
        .setProtectedHeader({ alg, kid: 'realm-key' })
        .sign(privateKey);
      expect(await reason(verifier.verify(signed))).toBe('algorithm');
    },
  );

  it('refuses an empty token as missing', async () => {
    expect(await reason(verifier.verify(''))).toBe('missing');
  });

  it.each(['not-a-jwt', 'a.b.c', '..'])('refuses the malformed token %j', async (value) => {
    expect(await reason(verifier.verify(value))).toBe('malformed');
  });

  it.each([
    ['a key set timeout', new errors.JWKSTimeout()],
    ['an invalid key set', new errors.JWKSInvalid()],
    ['a network failure', new TypeError('fetch failed')],
  ])('reports %s as unavailable keys, not as a bad token', async (_name, failure) => {
    const unreachable = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: () => Promise.reject(failure),
      now: () => NOW,
    });
    await expect(unreachable.verify(await token())).rejects.toBeInstanceOf(KeysUnavailableError);
  });

  it('tolerates the configured clock skew only', async () => {
    const lenient = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: realmKeys,
      clockToleranceSeconds: 30,
      now: () => NOW,
    });
    expect(await reason(lenient.verify(await token({ claims: { exp: nowSeconds - 10 } })))).toBe(
      'accepted',
    );
    expect(await reason(lenient.verify(await token({ claims: { exp: nowSeconds - 31 } })))).toBe(
      'expired',
    );
  });
});
