// Fictional tenants for the web app's end-to-end tests (apps/web/e2e/tenants.spec.ts), provisioned
// through the real provisioning CLI, so the owners get their roles in the access service as in
// production. Re-running is idempotent: an existing tenant is reported, not changed. Node built-ins
// only.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import type { ComposeContext } from '../infra/compose.ts';
import { provisioningEnv } from '../tenancy/provisioning-env.ts';

export interface E2eTenant {
  readonly slug: string;
  readonly name: string;
  /** One of the fictional users of the local realm (infra/keycloak). */
  readonly owner: 'alice' | 'bob';
}

/** alice owns two tenants and switches between them; bob's tenant must stay invisible to her. */
export const E2E_TENANTS: readonly E2eTenant[] = [
  { slug: 'e2e-north', name: 'North (e2e)', owner: 'alice' },
  { slug: 'e2e-south', name: 'South (e2e)', owner: 'alice' },
  { slug: 'e2e-west', name: 'West (e2e)', owner: 'bob' },
];

/** The payload of a JWT, unverified: only for a token this script just got from Keycloak itself. */
export function jwtSubject(token: string): string {
  const payload = token.split('.')[1] ?? '';
  const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (typeof claims === 'object' && claims !== null && 'sub' in claims) {
    const { sub } = claims;
    if (typeof sub === 'string' && sub !== '') return sub;
  }
  throw new Error('The token has no subject.');
}

/**
 * A local user's id, through the password grant of the realm's `local-dev-cli` client, which exists
 * only in the local realm (infra/keycloak).
 */
export async function localUserId(
  issuer: string,
  username: string,
  password: string,
): Promise<string> {
  const response = await fetch(`${issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'local-dev-cli',
      username,
      password,
      scope: 'openid',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok)
    throw new Error(`Keycloak refused the login of ${username} (${String(response.status)}).`);
  const body: unknown = await response.json();
  if (typeof body !== 'object' || body === null || !('access_token' in body)) {
    throw new Error('Keycloak answered without an access token.');
  }
  const { access_token: token } = body;
  if (typeof token !== 'string') throw new Error('Keycloak answered without an access token.');
  return jwtSubject(token);
}

/** Provisions the e2e tenants (or finds them provisioned); throws when one cannot be. */
export async function provisionE2eTenants(
  context: Pick<ComposeContext, 'root' | 'config' | 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): Promise<void> {
  const password = dotenv['LOCAL_TEST_USER_PASSWORD'] ?? '';
  if (password === '')
    throw new Error('.env lacks LOCAL_TEST_USER_PASSWORD. Run `pnpm env:init` first.');
  const issuer = `http://localhost:${String(context.ports.KEYCLOAK_PORT)}/realms/${context.config.name}`;
  const owners = new Map<string, string>();
  for (const username of new Set(E2E_TENANTS.map((tenant) => tenant.owner))) {
    owners.set(username, await localUserId(issuer, username, password));
  }
  const tenancy = path.join(context.root, 'services', 'tenancy');
  // Pool tenants only: no silo databases for the tests.
  const env = { ...process.env, ...provisioningEnv(context, dotenv, []) };
  for (const tenant of E2E_TENANTS) {
    const result = spawnSync(
      process.execPath,
      [
        'src/cli.ts',
        'tenant',
        'create',
        '--slug',
        tenant.slug,
        '--name',
        tenant.name,
        '--owner',
        owners.get(tenant.owner) ?? '',
      ],
      { cwd: tenancy, env, stdio: ['ignore', 'ignore', 'inherit'] },
    );
    if (result.status !== 0) {
      throw new Error(`Provisioning ${tenant.slug} failed (exit ${String(result.status)}).`);
    }
  }
}
