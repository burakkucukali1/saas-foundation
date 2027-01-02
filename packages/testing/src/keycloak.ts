import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { GenericContainer, Wait } from 'testcontainers';
import { readComposeService, readProjectName } from './compose-service.ts';
import { findRepositoryRoot, pinRyukImage } from './postgres.ts';

// A throwaway Keycloak for integration tests with the realm of the local infrastructure (same image
// digest, same realm file and login theme, fictional users), on its embedded development database. Start-up takes
// about half a minute.

const HTTP_PORT = 8080;
const MANAGEMENT_PORT = 9000;
const IMPORT_DIR = '/opt/keycloak/data/import';
const REALM_DIR = 'infra/keycloak/realms';
const THEMES_DIR = 'infra/keycloak/themes';

export interface TestKeycloakOptions {
  /** Port the web app's redirect URIs use (http://localhost:<port>/auth/callback). */
  readonly webPort?: number;
  /** More realms to import, as realm representations (for example a second issuer). */
  readonly extraRealms?: readonly Readonly<Record<string, unknown>>[];
}

export interface TestKeycloak {
  /** `http://<host>:<port>`, the base of every Keycloak URL. */
  readonly baseUrl: string;
  /** Name of the realm from infra/ (the project name). */
  readonly realm: string;
  /** Issuer of the realm's tokens: `<baseUrl>/realms/<realm>`. */
  issuer(realm?: string): string;
  /**
   * Password of the fictional users alice and bob, the web client's secret, and the secret of the
   * tenancy service's own client (`tenancy-service`, docs/adr/0034), of the operator's client
   * (`operator-service`, docs/adr/0038) and of the notification service's (docs/adr/0050).
   */
  readonly secrets: {
    readonly testUserPassword: string;
    readonly webClientSecret: string;
    readonly tenancyClientSecret: string;
    readonly operatorClientSecret: string;
    readonly notificationClientSecret: string;
    readonly notifierClientSecret: string;
    readonly directoryClientSecret: string;
  };
  /**
   * Logs a user in through the authorization code flow with PKCE, as a browser would (login form,
   * redirect), and exchanges the code: real tokens of a confidential client without a browser.
   */
  login(options: CodeFlowLogin): Promise<TokenSet>;
  /**
   * The browser part of a login started by the code under test: opens its authorization URL, signs
   * in on the login form and returns the redirect back to `redirectUri` (with code and state).
   */
  authorize(
    authorizationUrl: string,
    user: UserCredentials,
    redirectUri: string,
    /** To sign in again in the same browser; a new one by default. */
    browser?: CookieJar,
  ): Promise<URL>;
  stop(): Promise<void>;
}

export interface UserCredentials {
  readonly username: string;
  readonly password: string;
}

export interface CodeFlowLogin extends UserCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly realm?: string;
}

export interface TokenSet {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly id_token: string;
  readonly expires_in: number;
}

/** Cookies of one login, as a browser would keep them (names and values only). */
export class CookieJar {
  readonly #cookies = new Map<string, string>();

  store(response: Response): void {
    for (const header of response.headers.getSetCookie()) {
      const [pair = ''] = header.split(';');
      const index = pair.indexOf('=');
      if (index > 0) this.#cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  }

  header(): string {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

/**
 * Opens an authorization URL as a browser would, submits the login form and returns the redirect
 * back to the client (with code and state). Fails if Keycloak does not redirect to `redirectUri`.
 */
async function authorizeInBrowser(
  authorizationUrl: string,
  credentials: UserCredentials,
  redirectUri: string,
  jar = new CookieJar(),
): Promise<URL> {
  const page = await fetch(authorizationUrl, { headers: { cookie: jar.header() } });
  jar.store(page);
  const action = /<form[^>]+id="kc-form-login"[^>]+action="([^"]+)"/.exec(await page.text())?.[1];
  if (action === undefined) throw new Error(`No login form (status ${String(page.status)})`);
  const submitted = await fetch(action.replaceAll('&amp;', '&'), {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: jar.header() },
    body: new URLSearchParams({ username: credentials.username, password: credentials.password }),
  });
  jar.store(submitted);
  const location = submitted.headers.get('location') ?? '';
  if (!location.startsWith(redirectUri)) {
    throw new Error(`Login failed (status ${String(submitted.status)})`);
  }
  return new URL(location);
}

async function codeFlowLogin(
  baseUrl: string,
  realm: string,
  login: CodeFlowLogin,
): Promise<TokenSet> {
  const endpoint = `${baseUrl}/realms/${login.realm ?? realm}/protocol/openid-connect`;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const callback = await authorizeInBrowser(
    `${endpoint}/auth?${String(
      new URLSearchParams({
        client_id: login.clientId,
        response_type: 'code',
        scope: 'openid',
        redirect_uri: login.redirectUri,
        state: randomBytes(16).toString('base64url'),
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
    )}`,
    login,
    login.redirectUri,
  );
  const code = callback.searchParams.get('code');
  if (code === null) throw new Error('Login failed: no code in the redirect');
  const token = await fetch(`${endpoint}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: login.redirectUri,
      code_verifier: verifier,
      client_id: login.clientId,
      client_secret: login.clientSecret,
    }),
  });
  if (!token.ok) throw new Error(`Code exchange failed (status ${String(token.status)})`);
  return (await token.json()) as TokenSet;
}

export async function startTestKeycloak(options: TestKeycloakOptions = {}): Promise<TestKeycloak> {
  pinRyukImage();
  const root = findRepositoryRoot();
  const service = readComposeService(root, 'keycloak');
  const realm = readProjectName(root);
  const secrets = {
    testUserPassword: randomBytes(18).toString('base64url'),
    webClientSecret: randomBytes(24).toString('base64url'),
    tenancyClientSecret: randomBytes(24).toString('base64url'),
    operatorClientSecret: randomBytes(24).toString('base64url'),
    notificationClientSecret: randomBytes(24).toString('base64url'),
    notifierClientSecret: randomBytes(24).toString('base64url'),
    directoryClientSecret: randomBytes(24).toString('base64url'),
  };
  const container = await new GenericContainer(service.image)
    .withCommand(['start-dev', '--import-realm'])
    .withEnvironment({
      KC_BOOTSTRAP_ADMIN_USERNAME: 'admin',
      KC_BOOTSTRAP_ADMIN_PASSWORD: randomBytes(18).toString('base64url'),
      KC_HEALTH_ENABLED: 'true',
      LOCAL_TEST_USER_PASSWORD: secrets.testUserPassword,
      WEB_CLIENT_SECRET: secrets.webClientSecret,
      TENANCY_CLIENT_SECRET: secrets.tenancyClientSecret,
      OPERATOR_CLIENT_SECRET: secrets.operatorClientSecret,
      NOTIFICATION_CLIENT_SECRET: secrets.notificationClientSecret,
      NOTIFIER_CLIENT_SECRET: secrets.notifierClientSecret,
      DIRECTORY_CLIENT_SECRET: secrets.directoryClientSecret,
      WEB_PORT: String(options.webPort ?? 3000),
    })
    .withCopyFilesToContainer([
      {
        source: path.join(root, REALM_DIR, `${realm}-realm.json`),
        target: `${IMPORT_DIR}/${realm}-realm.json`,
      },
    ])
    .withCopyDirectoriesToContainer([
      { source: path.join(root, THEMES_DIR), target: '/opt/keycloak/themes' },
    ])
    .withCopyContentToContainer(
      (options.extraRealms ?? []).map((representation) => ({
        content: JSON.stringify(representation),
        target: `${IMPORT_DIR}/${String(representation['realm'])}-realm.json`,
      })),
    )
    .withExposedPorts(HTTP_PORT, MANAGEMENT_PORT)
    .withWaitStrategy(Wait.forHttp('/health/ready', MANAGEMENT_PORT).forStatusCode(200))
    .withStartupTimeout(180_000)
    .start();
  const baseUrl = `http://${container.getHost()}:${String(container.getMappedPort(HTTP_PORT))}`;
  return {
    baseUrl,
    realm,
    issuer: (name = realm) => `${baseUrl}/realms/${name}`,
    secrets,
    login: (login) => codeFlowLogin(baseUrl, realm, login),
    authorize: authorizeInBrowser,
    async stop() {
      await container.stop();
    },
  };
}
