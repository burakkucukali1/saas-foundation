import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { infraPorts } from '../src/infra/ports.ts';
import {
  findTenantDataServices,
  provisioningEnv,
  type TenantDataService,
} from '../src/tenancy/provisioning-env.ts';

const ROOT = path.join(tmpdir(), 'fictional-product');
const context = { root: ROOT, ports: infraPorts(20000) };
const dotenv = {
  TENANCY_APP_PASSWORD: 'fictional/app+pass',
  TENANCY_MIGRATOR_PASSWORD: 'fictional-migrator',
  RABBITMQ_TENANCY_PASSWORD: 'fictional@broker',
  POSTGRES_SUPERUSER_PASSWORD: 'fictional-superuser',
  SAMPLE_MIGRATOR_PASSWORD: 'fictional-sample',
};
const SAMPLE: TenantDataService = { name: 'sample', migrations: 'examples/sample/migrations' };
const LEDGER: TenantDataService = { name: 'ledger', migrations: 'services/ledger/migrations' };

describe('the provisioning CLI environment', () => {
  it('connects as the tenancy roles to the local ports, with escaped passwords', () => {
    const env = provisioningEnv(context, dotenv, []);
    const app = new URL(env['DATABASE_URL'] ?? '');
    expect(app.host).toBe('127.0.0.1:20432');
    expect(app.username).toBe('tenancy_app');
    expect(decodeURIComponent(app.password)).toBe('fictional/app+pass');
    expect(app.pathname).toBe('/tenancy');
    expect(new URL(env['MIGRATION_DATABASE_URL'] ?? '').username).toBe('tenancy_migrator');
    const broker = new URL(env['RABBITMQ_URL'] ?? '');
    expect(broker.host).toBe('127.0.0.1:20672');
    expect(broker.username).toBe('tenancy');
    expect(decodeURIComponent(broker.password)).toBe('fictional@broker');
    const admin = new URL(env['ADMIN_DATABASE_URL'] ?? '');
    expect([admin.username, admin.pathname]).toEqual(['postgres', '/postgres']);
    expect(env['SILO_SERVICES']).toBe('');
  });

  it('offers silo databases only of the tenant-data services the local infrastructure provisions', () => {
    const env = provisioningEnv(context, dotenv, [LEDGER, SAMPLE]);
    expect(env['SILO_SERVICES']).toBe(`sample=${path.join(ROOT, 'examples/sample/migrations')}`);
    const sample = new URL(env['SAMPLE_MIGRATION_DATABASE_URL'] ?? '');
    expect([sample.username, sample.pathname]).toEqual(['sample_migrator', '/sample']);
    expect(env['LEDGER_MIGRATION_DATABASE_URL']).toBeUndefined();
  });

  it('names every missing key and asks for env:init', () => {
    expect(() => provisioningEnv(context, { TENANCY_APP_PASSWORD: 'x' }, [])).toThrow(
      '.env lacks TENANCY_MIGRATOR_PASSWORD, RABBITMQ_TENANCY_PASSWORD, POSTGRES_SUPERUSER_PASSWORD. Run `pnpm env:init` first.',
    );
  });
});

describe('finding tenant-data services', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'tenant-data-'));
    const service = (folder: string, name: string, migrations: readonly string[]): void => {
      const dir = path.join(root, folder, name, 'migrations');
      mkdirSync(dir, { recursive: true });
      for (const file of migrations) writeFileSync(path.join(dir, file), '-- fictional\n');
    };
    service('examples', 'sample', ['1766400000000_create-tenant-placements.sql']);
    service('services', 'ledger', ['1_create-tenant-placements.sql', '2_more.sql']);
    service('services', 'access', ['1766300000000_create-access.sql']);
    service('services', 'Bad-Name', ['1_create-tenant-placements.sql']);
    mkdirSync(path.join(root, 'services', 'nomigrations'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('finds the services whose migrations create the placement read model', () => {
    expect(findTenantDataServices(root)).toEqual([LEDGER, SAMPLE]);
  });

  it('finds none in a copy without services', () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'tenant-data-empty-'));
    try {
      expect(findTenantDataServices(empty)).toEqual([]);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
