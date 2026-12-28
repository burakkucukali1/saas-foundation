import { EventEmitter } from 'node:events';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  setTransactionTenant,
  TransactionSettingError,
  withSettingsTransaction,
  withTenantTransaction,
} from '../src/tenant.ts';

// A fake pool that records statements and parameters; the integration tests run the same code
// against PostgreSQL with row-level security.

function fakePool() {
  const client = Object.assign(new EventEmitter(), {
    calls: [] as { text: string; values: unknown }[],
    release: vi.fn(),
    query: vi.fn((text: string, values?: unknown) => {
      client.calls.push({ text, values });
      return Promise.resolve({ rows: [], command: text.split(' ')[0] });
    }),
  });
  const connect = vi.fn(() => Promise.resolve(client));
  // Test double: only connect() and the client methods above are used.
  return { pool: { connect } as unknown as pg.Pool, client, connect };
}

/** Test double: only query() of the fake client is used. */
function asClient(client: ReturnType<typeof fakePool>['client']): pg.PoolClient {
  return client as unknown as pg.PoolClient;
}

const TENANT = '0b1c2d3e-0000-4000-8000-00000000000a';

describe('withTenantTransaction', () => {
  it('sets the tenant with set_config(..., true) as the first statement of the transaction', async () => {
    const { pool, client } = fakePool();
    await withTenantTransaction(pool, TENANT, async (tx) => {
      await tx.query('SELECT 1');
    });
    expect(client.calls).toEqual([
      { text: 'BEGIN', values: undefined },
      { text: 'SELECT set_config($1, $2, true)', values: ['app.tenant_id', TENANT] },
      { text: 'SELECT 1', values: undefined },
      { text: 'COMMIT', values: undefined },
    ]);
  });

  it('normalises the tenant id to lower case, as PostgreSQL prints uuids', async () => {
    const { pool, client } = fakePool();
    await withTenantTransaction(pool, TENANT.toUpperCase(), () => Promise.resolve());
    expect(client.calls[1]?.values).toEqual(['app.tenant_id', TENANT]);
  });

  it.each(['', 'not-a-uuid', `${TENANT}' OR true --`, ` ${TENANT}`])(
    'refuses the tenant id %j without taking a connection',
    async (tenantId) => {
      const { pool, connect } = fakePool();
      await expect(withTenantTransaction(pool, tenantId, () => Promise.resolve())).rejects.toThrow(
        TransactionSettingError,
      );
      expect(connect).not.toHaveBeenCalled();
    },
  );
});

describe('setTransactionTenant', () => {
  it('scopes the rest of an open transaction to the tenant, local to the transaction', async () => {
    const { client } = fakePool();
    await setTransactionTenant(asClient(client), TENANT.toUpperCase());
    expect(client.calls).toEqual([
      { text: 'SELECT set_config($1, $2, true)', values: ['app.tenant_id', TENANT] },
    ]);
  });

  it.each(['', 'not-a-uuid', `${TENANT}' OR true --`])(
    'refuses the tenant id %j without a statement',
    async (tenantId) => {
      const { client } = fakePool();
      await expect(setTransactionTenant(asClient(client), tenantId)).rejects.toThrow(
        TransactionSettingError,
      );
      expect(client.calls).toEqual([]);
    },
  );
});

describe('withSettingsTransaction', () => {
  it('sets every setting in one statement, with parameters only', async () => {
    const { pool, client } = fakePool();
    await withSettingsTransaction(pool, { 'app.tenant_id': TENANT, 'app.subject': "o'hara" }, () =>
      Promise.resolve(),
    );
    expect(client.calls[1]).toEqual({
      text: 'SELECT set_config($1, $2, true), set_config($3, $4, true)',
      values: ['app.tenant_id', TENANT, 'app.subject', "o'hara"],
    });
  });

  it.each([
    [{}, 'No settings given.'],
    [{ tenant_id: TENANT }, 'Invalid setting name tenant_id.'],
    [{ 'app.Tenant': TENANT }, 'Invalid setting name app.Tenant.'],
    [{ 'app.subject': '' }, 'Empty value for app.subject.'],
    [{ 'app.tenant_id': 'not-a-uuid' }, 'The tenant id must be a UUID.'],
  ])('refuses %j without taking a connection', async (settings, message) => {
    const { pool, connect } = fakePool();
    await expect(withSettingsTransaction(pool, settings, () => Promise.resolve())).rejects.toThrow(
      message,
    );
    expect(connect).not.toHaveBeenCalled();
  });
});
