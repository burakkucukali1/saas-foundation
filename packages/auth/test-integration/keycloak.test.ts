import type { AddressInfo } from 'node:net';
import { createRemoteJWKSet, decodeJwt, SignJWT } from 'jose';
import { createHttpApp } from '@workspace/http';
import { createLogger } from '@workspace/logger';
import { startTestKeycloak, type TestKeycloak, type TokenSet } from '@workspace/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  callingService,
  clientCredentialsTokens,
  createAccessTokenVerifier,
  InvalidTokenError,
  requireAuthentication,
  requireCallingService,
  serviceClientId,
  ServiceTokenUnavailableError,
  type AccessTokenVerifier,
} from '../src/index.ts';

// Tokens from a real Keycloak with the realm of infra/ (Stage 4 acceptance criteria): expired tokens,
// a wrong audience, a wrong issuer, alg none and HMAC-signed tokens are refused.

const AUDIENCE = 'api';
const WEB_PORT = 3000;
const OTHER_REALM = 'other-issuer';

/** A second realm whose tokens carry the right audience: only the issuer (and keys) differ. */
const otherRealm = {
  realm: OTHER_REALM,
  enabled: true,
  clients: [
    {
      clientId: 'cli',
      publicClient: true,
      standardFlowEnabled: false,
      directAccessGrantsEnabled: true,
      protocolMappers: [
        {
          name: 'api audience',
          protocol: 'openid-connect',
          protocolMapper: 'oidc-audience-mapper',
          config: { 'included.custom.audience': AUDIENCE, 'access.token.claim': 'true' },
        },
      ],
    },
  ],
  users: [
    {
      username: 'carol',
      email: 'carol@example.test',
      firstName: 'Carol',
      lastName: 'Example',
      enabled: true,
      emailVerified: true,
      credentials: [{ type: 'password', value: 'fictional-password-carol', temporary: false }],
    },
  ],
};

let keycloak: TestKeycloak;
let verifier: AccessTokenVerifier;
let alice: TokenSet;

async function passwordGrant(realm: string, clientId: string, username: string, password: string) {
  const response = await fetch(`${keycloak.issuer(realm)}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: clientId, username, password }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { access_token: string }).access_token;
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

beforeAll(async () => {
  keycloak = await startTestKeycloak({ webPort: WEB_PORT, extraRealms: [otherRealm] });
  verifier = createAccessTokenVerifier({ issuer: keycloak.issuer(), audience: AUDIENCE });
  alice = await keycloak.login({
    username: 'alice',
    password: keycloak.secrets.testUserPassword,
    clientId: 'web',
    clientSecret: keycloak.secrets.webClientSecret,
    redirectUri: `http://localhost:${String(WEB_PORT)}/auth/callback`,
  });
});

afterAll(async () => {
  await keycloak.stop();
});

describe('access tokens of the realm', () => {
  it("accepts the web client's access token and returns the user", async () => {
    const principal = await verifier.verify(alice.access_token);
    expect(principal.username).toBe('alice');
    expect(principal.clientId).toBe('web');
    expect(principal.subject).toBe(decodeJwt(alice.access_token).sub);
    // The realm's default `email` scope puts the verified address into the access token.
    expect(principal.email).toBe('alice@example.test');
  });

  it('refuses the same token once it has expired', async () => {
    const { exp = 0 } = decodeJwt(alice.access_token);
    const later = createAccessTokenVerifier({
      issuer: keycloak.issuer(),
      audience: AUDIENCE,
      now: () => new Date((exp + 1) * 1000),
    });
    expect(await reason(later.verify(alice.access_token))).toBe('expired');
  });

  it('refuses a token issued for another audience', async () => {
    const token = await passwordGrant(
      keycloak.realm,
      'local-dev-cli',
      'bob',
      keycloak.secrets.testUserPassword,
    );
    expect(await reason(verifier.verify(token))).toBe('audience');
  });

  it('refuses the ID token, which is not an access token', async () => {
    expect(await reason(verifier.verify(alice.id_token))).toMatch(/^(audience|claims)$/);
  });
});

describe('tokens of another issuer', () => {
  let foreign: string;

  beforeAll(async () => {
    foreign = await passwordGrant(OTHER_REALM, 'cli', 'carol', 'fictional-password-carol');
  });

  it('refuses a token from another realm with the right audience', async () => {
    expect(await reason(verifier.verify(foreign))).toMatch(/^(issuer|signature)$/);
  });

  it('refuses it on the issuer alone, even when its signature is valid', async () => {
    const otherKeys = createRemoteJWKSet(
      new URL(`${keycloak.issuer(OTHER_REALM)}/protocol/openid-connect/certs`),
    );
    const sameKeysWrongIssuer = createAccessTokenVerifier({
      issuer: keycloak.issuer(),
      audience: AUDIENCE,
      keys: otherKeys,
    });
    expect(await reason(sameKeysWrongIssuer.verify(foreign))).toBe('issuer');
  });
});

describe('forged tokens', () => {
  it('refuses alg none with the claims of a real token', async () => {
    const [, payload] = alice.access_token.split('.');
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    expect(await reason(verifier.verify(`${header}.${payload ?? ''}.`))).toBe('algorithm');
  });

  it("refuses an HS256 token signed with the realm's public key as the secret", async () => {
    const certs = (await (
      await fetch(`${keycloak.issuer()}/protocol/openid-connect/certs`)
    ).json()) as { keys: { kid: string; use?: string; x5c?: string[] }[] };
    const signing = certs.keys.find((key) => key.use === 'sig' && key.x5c !== undefined);
    expect(signing?.x5c?.[0], 'the realm publishes its signing certificate').toBeDefined();
    const secret = new TextEncoder().encode(signing?.x5c?.[0] ?? 'missing');
    const claims = decodeJwt(alice.access_token);
    const forged = await new SignJWT({ ...claims, preferred_username: 'admin' })
      .setProtectedHeader({ alg: 'HS256', kid: signing?.kid ?? '', typ: 'JWT' })
      .sign(secret);
    expect(await reason(verifier.verify(forged))).toBe('algorithm');
  });
});

describe("a service's own identity (docs/adr/0034)", () => {
  const tokenUrl = () => `${keycloak.issuer()}/protocol/openid-connect/token`;

  it('gets the tenancy service a token of its own, which verifies and names the service', async () => {
    const tokens = clientCredentialsTokens({
      issuer: keycloak.issuer(),
      clientId: serviceClientId('tenancy'),
      clientSecret: keycloak.secrets.tenancyClientSecret,
    });
    const caller = await verifier.verify(await tokens.token());
    expect(caller.clientId).toBe('tenancy-service');
    expect(caller.username).toBe('service-account-tenancy-service');
    expect(callingService(caller)).toBe('tenancy');
  });

  it('gets the operator a token of its own, which names the operator (docs/adr/0038)', async () => {
    const tokens = clientCredentialsTokens({
      issuer: keycloak.issuer(),
      clientId: serviceClientId('operator'),
      clientSecret: keycloak.secrets.operatorClientSecret,
    });
    const caller = await verifier.verify(await tokens.token());
    expect(caller.clientId).toBe('operator-service');
    expect(callingService(caller)).toBe('operator');
  });

  it("does not take a user's token for a service's", async () => {
    expect(callingService(await verifier.verify(alice.access_token))).toBeUndefined();
  });

  it("guards a service-only route with real tokens: the service's passes, a user's gets 403", async () => {
    const logger = createLogger({ name: 'auth-it', level: 'silent' });
    const app = createHttpApp({
      logger,
      routes: (router) => {
        router.use('/internal', requireAuthentication(verifier, logger));
        router.post('/internal/removals', (_request, response) => {
          requireCallingService(response, 'tenancy');
          response.status(204).end();
        });
      },
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/internal/removals`;
      const post = async (token: string) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
        });
        await response.body?.cancel();
        return response.status;
      };
      const service = clientCredentialsTokens({
        issuer: keycloak.issuer(),
        clientId: serviceClientId('tenancy'),
        clientSecret: keycloak.secrets.tenancyClientSecret,
      });
      expect(await post(await service.token())).toBe(204);
      expect(await post(alice.access_token)).toBe(403);
      // The operator is a service of its own, not tenancy's stand-in (docs/adr/0038).
      const operator = clientCredentialsTokens({
        issuer: keycloak.issuer(),
        clientId: serviceClientId('operator'),
        clientSecret: keycloak.secrets.operatorClientSecret,
      });
      expect(await post(await operator.token())).toBe(403);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('refuses the wrong secret', async () => {
    const tokens = clientCredentialsTokens({
      issuer: keycloak.issuer(),
      clientId: serviceClientId('tenancy'),
      clientSecret: 'fictional-wrong-secret',
    });
    await expect(tokens.token()).rejects.toThrow(ServiceTokenUnavailableError);
  });

  it("lets no user sign in through the service's client", async () => {
    const password = await fetch(tokenUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'password',
        client_id: 'tenancy-service',
        client_secret: keycloak.secrets.tenancyClientSecret,
        username: 'alice',
        password: keycloak.secrets.testUserPassword,
      }),
    });
    expect(password.status).toBe(400);
    expect(await password.json()).toMatchObject({ error: 'unauthorized_client' });
    // The device grant would let a user sign in on another screen: refused too. (The browser
    // login is off in the realm file: tooling/scripts/test/keycloak-realm.test.ts.)
    const device = await fetch(`${keycloak.issuer()}/protocol/openid-connect/auth/device`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: 'tenancy-service',
        client_secret: keycloak.secrets.tenancyClientSecret,
      }),
    });
    expect(device.status).toBe(400);
    expect(await device.json()).toMatchObject({ error: 'unauthorized_client' });
  });
});
