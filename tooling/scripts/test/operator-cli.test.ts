import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { infraPorts } from '../src/infra/ports.ts';
import {
  OPERATOR_CLIENT_ID,
  OperatorRequestError,
  operatorApi,
  operatorToken,
  type Fetch,
} from '../src/operator/operator-api.ts';
import { OperatorUsageError, parseOperatorArgs } from '../src/operator/operator-args.ts';
import { runOperatorCommand } from '../src/operator/operator-run.ts';
import { operatorSettings } from '../src/operator/operator-settings.ts';

// The operator's actions of `pnpm cli` (docs/adr/0038). Fictional tenants, tokens and secrets only.

const TENANT = '0b0c5c1e-7d1a-4a52-9a43-6b1f3c2d4e5f';
const NORTH = {
  id: TENANT,
  slug: 'north',
  name: 'North',
  placement: 'pool',
  status: 'active',
  createdAt: '2026-12-01T09:00:00.000Z',
};

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

/** A fetch that answers each call from `answer`, and keeps what it was asked. */
function fakeFetch(answer: (url: string) => { status: number; body: unknown }): {
  fetch: Fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchFn: Fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(headers.entries()),
      body:
        typeof init?.body === 'string'
          ? init.body
          : init?.body instanceof URLSearchParams
            ? init.body.toString()
            : undefined,
    });
    const { status, body } = answer(url);
    return Promise.resolve(Response.json(body, { status }));
  };
  return { fetch: fetchFn, calls };
}

const api = (fetchFn: Fetch) =>
  operatorApi({
    tenancyUrl: 'http://127.0.0.1:20401',
    entitlementUrl: 'http://127.0.0.1:20403',
    token: 'fictional-operator-token',
    fetch: fetchFn,
  });

describe('the operator actions of pnpm cli', () => {
  it.each([
    [['tenants', 'list'], { action: 'tenants list' }],
    [
      ['tenants', 'list', '--limit', '20', '--after', 'north'],
      { action: 'tenants list', limit: 20, after: 'north' },
    ],
    [['tenant', 'show', '--tenant', 'north'], { action: 'tenant show', tenant: 'north' }],
    [
      ['members', 'list', '--tenant', TENANT.toUpperCase()],
      { action: 'members list', tenant: TENANT },
    ],
    [['plan', 'show', '--tenant', 'north'], { action: 'plan show', tenant: 'north' }],
    [
      ['plan', 'change', '--plan', 'team', '--tenant', 'north'],
      { action: 'plan change', tenant: 'north', plan: 'team' },
    ],
  ])('parses %j', (args, command) => {
    expect(parseOperatorArgs(args)).toEqual(command);
  });

  it.each([
    [[]],
    [['tenants', 'delete']],
    [['tenants', 'list', '--limit', '0']],
    [['tenants', 'list', '--limit', '101']],
    [['tenants', 'list', '--after']],
    [['tenant', 'show']],
    [['tenant', 'show', '--tenant', 'North!']],
    [['tenant', 'show', '--tenant', 'north', '--tenant', 'south']],
    [['tenant', 'show', '--tenant', 'north', '--plan', 'team']],
    [['plan', 'change', '--tenant', 'north']],
    [['plan', 'change', '--tenant', 'north', '--plan', 'Team']],
    [['plan', 'change', 'north', 'team']],
  ])('refuses %j with the usage', (args) => {
    expect(() => parseOperatorArgs(args)).toThrow(OperatorUsageError);
    expect(() => parseOperatorArgs(args)).toThrow('plan change --tenant <slug|id> --plan <plan>');
  });

  it('pnpm cli refuses an unknown action with exit code 2 and the usage, before it reads .env', () => {
    const cli = path.join(import.meta.dirname, '..', 'src', 'operator', 'cli.ts');
    const result = spawnSync(process.execPath, [cli, 'tenants', 'delete'], {
      encoding: 'utf8',
      // No .env path reaches it: a refusal must not need one.
      env: { PATH: process.env['PATH'] ?? '', SystemRoot: process.env['SystemRoot'] ?? '' },
      timeout: 15_000,
    });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('plan change --tenant <slug|id> --plan <plan>');
  });

  it("gets a token of the operator's own client through the client credentials grant", async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 200,
      body: { access_token: 'fictional-operator-token', token_type: 'Bearer' },
    }));
    const issuer = 'http://localhost:20180/realms/saas-foundation';
    expect(await operatorToken(issuer, 'fictional-secret', fetch)).toBe('fictional-operator-token');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${issuer}/protocol/openid-connect/token`);
    expect(Object.fromEntries(new URLSearchParams(calls[0]?.body))).toEqual({
      grant_type: 'client_credentials',
      client_id: OPERATOR_CLIENT_ID,
      client_secret: 'fictional-secret',
    });
  });

  it('fails without the secret in the message when Keycloak refuses the client', async () => {
    const { fetch } = fakeFetch(() => ({ status: 401, body: { error: 'unauthorized_client' } }));
    const refused = operatorToken('http://localhost:20180/realms/x', 'fictional-secret', fetch);
    await expect(refused).rejects.toThrow('The operator token failed (401).');
    await expect(refused).rejects.not.toThrow('fictional-secret');
  });

  it('puts a tenant given by its slug on a plan: it looks the tenant up, then changes the plan', async () => {
    const { fetch, calls } = fakeFetch((url) =>
      url.endsWith('/operator/tenants/north')
        ? { status: 200, body: NORTH }
        : { status: 200, body: { plan: 'team', previousPlan: 'free', changed: true } },
    );
    const command = parseOperatorArgs(['plan', 'change', '--tenant', 'north', '--plan', 'team']);
    expect(await runOperatorCommand(command, api(fetch))).toEqual({
      plan: 'team',
      previousPlan: 'free',
      changed: true,
    });
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ['GET', 'http://127.0.0.1:20401/operator/tenants/north', undefined],
      ['PUT', `http://127.0.0.1:20403/operator/tenants/${TENANT}/plan`, '{"plan":"team"}'],
    ]);
    for (const call of calls) {
      expect(call.headers['authorization']).toBe('Bearer fictional-operator-token');
    }
  });

  it('looks a tenant given by its id up too, so a mistyped id reaches no other service', async () => {
    const { fetch, calls } = fakeFetch((url) =>
      url.endsWith(`/operator/tenants/${TENANT}`)
        ? { status: 200, body: NORTH }
        : {
            status: 200,
            body: { items: [{ subject: 'user-a', since: '2026-12-01T09:00:00.000Z' }] },
          },
    );
    const command = parseOperatorArgs(['members', 'list', '--tenant', TENANT]);
    expect(await runOperatorCommand(command, api(fetch))).toEqual({
      items: [{ subject: 'user-a', since: '2026-12-01T09:00:00.000Z' }],
    });
    expect(calls.map((call) => call.url)).toEqual([
      `http://127.0.0.1:20401/operator/tenants/${TENANT}`,
      `http://127.0.0.1:20401/operator/tenants/${TENANT}/members`,
    ]);

    const unknown = fakeFetch(() => ({ status: 404, body: { title: 'Not Found' } }));
    const change = parseOperatorArgs(['plan', 'change', '--tenant', TENANT, '--plan', 'team']);
    await expect(runOperatorCommand(change, api(unknown.fetch))).rejects.toThrow(
      'Showing the tenant failed (404: Not Found).',
    );
    expect(unknown.calls.map((call) => call.url)).toEqual([
      `http://127.0.0.1:20401/operator/tenants/${TENANT}`,
    ]);
  });

  it("lists the tenants a page at a time, and shows a tenant's plan", async () => {
    const { fetch, calls } = fakeFetch((url) =>
      url.includes('/entitlements')
        ? {
            status: 200,
            body: { plan: { key: 'free', name: 'Free' }, features: [], meters: [] },
          }
        : url.endsWith(`/operator/tenants/${TENANT}`)
          ? { status: 200, body: NORTH }
          : { status: 200, body: { items: [NORTH] } },
    );
    const listed = await runOperatorCommand(
      parseOperatorArgs(['tenants', 'list', '--limit', '1', '--after', 'east']),
      api(fetch),
    );
    expect(listed).toEqual({ items: [NORTH] });
    const plan = await runOperatorCommand(
      parseOperatorArgs(['plan', 'show', '--tenant', TENANT]),
      api(fetch),
    );
    expect(plan).toEqual({ plan: { key: 'free', name: 'Free' }, features: [], meters: [] });
    expect(calls.map((call) => call.url)).toEqual([
      'http://127.0.0.1:20401/operator/tenants?limit=1&after=east',
      `http://127.0.0.1:20401/operator/tenants/${TENANT}`,
      `http://127.0.0.1:20403/operator/tenants/${TENANT}/entitlements`,
    ]);
  });

  it("fails with the status and the problem's title, and changes nothing after a failed look-up", async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 404,
      body: { type: 'about:blank', title: 'Not Found', status: 404 },
    }));
    const command = parseOperatorArgs(['plan', 'change', '--tenant', 'nowhere', '--plan', 'team']);
    const failed = runOperatorCommand(command, api(fetch));
    await expect(failed).rejects.toBeInstanceOf(OperatorRequestError);
    await expect(failed).rejects.toThrow('Showing the tenant failed (404: Not Found).');
    expect(calls).toHaveLength(1);
  });

  it('refuses an answer outside what it expects', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { items: 'none' } }));
    await expect(
      runOperatorCommand(parseOperatorArgs(['tenants', 'list']), api(fetch)),
    ).rejects.toThrow();
  });

  it('finds Keycloak and the services on the local ports, and needs the secret from .env', () => {
    const context = { config: { name: 'saas-foundation' }, ports: infraPorts(20000) };
    const settings = operatorSettings(context, {
      OPERATOR_CLIENT_SECRET: 'fictional-secret',
    });
    expect(settings).toEqual({
      issuer: `http://localhost:${String(context.ports.KEYCLOAK_PORT)}/realms/saas-foundation`,
      clientSecret: 'fictional-secret',
      tenancyUrl: `http://127.0.0.1:${String(context.ports.TENANCY_PORT)}`,
      entitlementUrl: `http://127.0.0.1:${String(context.ports.ENTITLEMENT_PORT)}`,
    });
    expect(() => operatorSettings(context, {})).toThrow(
      '.env lacks OPERATOR_CLIENT_SECRET. Run `pnpm env:init` first.',
    );
  });
});
