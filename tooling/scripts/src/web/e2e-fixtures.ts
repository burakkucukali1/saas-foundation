// Fictional tenants for the web app's end-to-end tests (apps/web/e2e/tenants.spec.ts), provisioned
// through the real provisioning CLI, so the owners get their roles in the access service as in
// production. Re-running is idempotent: an existing tenant is reported, not changed. Node built-ins
// only.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import type { ComposeContext } from '../infra/compose.ts';
import { provisioningEnv } from '../tenancy/provisioning-env.ts';
import { servicePostgresUrl } from './local-services.ts';

export interface E2eTenant {
  readonly slug: string;
  readonly name: string;
  /** One of the fictional users of the local realm (infra/keycloak). */
  readonly owner: 'alice' | 'bob';
}

/**
 * alice owns North and South and switches between them; bob's tenant must stay invisible to her.
 * East is alice's alone, for the billing tests (apps/web/e2e/billing.spec.ts), so buying a plan
 * there changes no limit another test relies on.
 */
export const E2E_TENANTS: readonly E2eTenant[] = [
  { slug: 'e2e-north', name: 'North (e2e)', owner: 'alice' },
  { slug: 'e2e-south', name: 'South (e2e)', owner: 'alice' },
  { slug: 'e2e-west', name: 'West (e2e)', owner: 'bob' },
  { slug: 'e2e-east', name: 'East (e2e)', owner: 'alice' },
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The tenant id of the provisioning CLI's result: one JSON line with `tenantId` on stdout. */
export function provisionedTenantId(stdout: string): string {
  const line = stdout.trim().split('\n').at(-1) ?? '';
  let result: unknown;
  try {
    result = JSON.parse(line);
  } catch {
    result = undefined;
  }
  if (typeof result === 'object' && result !== null && 'tenantId' in result) {
    const { tenantId } = result;
    if (typeof tenantId === 'string' && UUID.test(tenantId)) return tenantId.toLowerCase();
  }
  throw new Error('The provisioning CLI printed no tenant id.');
}

/**
 * Provisions the e2e tenants (or finds them provisioned) and returns their ids by slug, for tests
 * that act as an operator would (the entitlement CLI takes a tenant id); throws when one cannot be.
 */
export async function provisionE2eTenants(
  context: Pick<ComposeContext, 'root' | 'config' | 'ports'>,
  dotenv: Readonly<Record<string, string>>,
): Promise<Readonly<Record<string, string>>> {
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
  const ids: Record<string, string> = {};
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
      { cwd: tenancy, env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' },
    );
    if (result.status !== 0) {
      throw new Error(`Provisioning ${tenant.slug} failed (exit ${String(result.status)}).`);
    }
    ids[tenant.slug] = provisionedTenantId(result.stdout);
  }
  return ids;
}

/** An operator action the e2e tests ask for (e2e-operator.ts); the tests never hold a secret. */
export interface OperatorCommand {
  readonly action: 'plan-assign';
  readonly tenantId: string;
  readonly plan: string;
}

const PLAN_KEY = /^[a-z][a-z0-9-]{0,62}$/;

/** Parses `plan assign --tenant <uuid> --plan <key>`; throws with the usage otherwise. */
export function parseOperatorArgs(args: readonly string[]): OperatorCommand {
  const usage = 'Usage: e2e-operator.ts plan assign --tenant <tenant id> --plan <plan>';
  const [noun, verb, ...rest] = args;
  if (noun !== 'plan' || verb !== 'assign' || rest.length !== 4) throw new Error(usage);
  const options = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2) {
    const name = rest[index] ?? '';
    const value = rest[index + 1] ?? '';
    if ((name !== '--tenant' && name !== '--plan') || options.has(name)) throw new Error(usage);
    options.set(name, value);
  }
  const tenantId = options.get('--tenant') ?? '';
  const plan = options.get('--plan') ?? '';
  if (!UUID.test(tenantId) || !PLAN_KEY.test(plan)) throw new Error(usage);
  return { action: 'plan-assign', tenantId: tenantId.toLowerCase(), plan };
}

/**
 * The environment of the entitlement CLI for an operator action: its app role and nothing else of
 * .env (least privilege), plus what Node needs to run.
 */
export function entitlementCliEnv(
  context: Pick<ComposeContext, 'ports'>,
  dotenv: Readonly<Record<string, string>>,
  base: NodeJS.ProcessEnv = process.env,
): Readonly<Record<string, string>> {
  if ((dotenv['ENTITLEMENT_APP_PASSWORD'] ?? '') === '') {
    throw new Error('.env lacks ENTITLEMENT_APP_PASSWORD. Run `pnpm env:init` first.');
  }
  const env: Record<string, string> = {
    DATABASE_URL: servicePostgresUrl('entitlement', 'app', context, dotenv),
    LOG_LEVEL: 'warn',
  };
  for (const name of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP']) {
    const value = base[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** As an operator would: the entitlement service's CLI puts the tenant on a plan. */
export function assignE2ePlan(
  context: Pick<ComposeContext, 'root' | 'ports'>,
  dotenv: Readonly<Record<string, string>>,
  command: OperatorCommand,
): void {
  const result = spawnSync(
    process.execPath,
    ['src/cli.ts', 'plan', 'assign', '--tenant', command.tenantId, '--plan', command.plan],
    {
      cwd: path.join(context.root, 'services', 'entitlement'),
      env: entitlementCliEnv(context, dotenv),
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  if (result.status !== 0) {
    throw new Error(`Assigning the plan failed (exit ${String(result.status)}).`);
  }
}
