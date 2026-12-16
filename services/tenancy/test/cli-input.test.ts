import { describe, expect, it } from 'vitest';
import { provisioningConfig, siloServices } from '../src/config.ts';
import { parseTenantCommand, UsageError } from '../src/presentation/cli/tenant-command.ts';

const REQUIRED = ['--slug', 'harbor-lights', '--name', 'Harbor Lights', '--owner', 'owner-sub-1'];

describe('the tenant command line', () => {
  it('reads tenant create with a pool placement by default', () => {
    expect(parseTenantCommand(['tenant', 'create', ...REQUIRED])).toEqual({
      slug: 'harbor-lights',
      name: 'Harbor Lights',
      owner: 'owner-sub-1',
      placement: 'pool',
    });
  });

  it('reads a silo placement', () => {
    expect(
      parseTenantCommand(['tenant', 'create', ...REQUIRED, '--placement', 'silo']).placement,
    ).toBe('silo');
  });

  it.each([
    ['no command', REQUIRED],
    ['another command', ['tenant', 'delete', ...REQUIRED]],
    ['an extra word', ['tenant', 'create', 'now', ...REQUIRED]],
    ['a missing owner', ['tenant', 'create', '--slug', 'harbor-lights', '--name', 'Harbor']],
    ['an unknown option', ['tenant', 'create', ...REQUIRED, '--force']],
    ['an option without its value', ['tenant', 'create', ...REQUIRED, '--placement']],
    ['an unknown placement', ['tenant', 'create', ...REQUIRED, '--placement', 'cloud']],
    [
      'an owner with a space',
      [
        'tenant',
        'create',
        '--slug',
        'harbor-lights',
        '--name',
        'Harbor',
        '--owner',
        'ada lovelace',
      ],
    ],
  ])('refuses %s, and shows the usage', (_case, args) => {
    expect(() => parseTenantCommand(args)).toThrow(UsageError);
    expect(() => parseTenantCommand(args)).toThrow(/Usage: tenant create/);
  });
});

describe('the silo services of the provisioning configuration', () => {
  const base = {
    DATABASE_URL: 'postgresql://tenancy_app:placeholder@localhost:5432/tenancy',
    RABBITMQ_URL: 'amqp://tenancy:placeholder@localhost:5672',
  };

  it('needs no silo services, admin or timeout for pool tenants', () => {
    const config = provisioningConfig.parse(base);
    expect(config.OWNER_CONFIRMATION_TIMEOUT_MS).toBe(30_000);
    expect(siloServices(config, {})).toEqual([]);
  });

  it("reads each service's migrations folder and its migrator's connection string", () => {
    const env = {
      ...base,
      SILO_SERVICES: 'sample=examples/sample/migrations, ledger2=/srv/ledger2/migrations',
      SAMPLE_MIGRATION_DATABASE_URL: 'postgresql://sample_migrator:placeholder@localhost/sample',
      LEDGER2_MIGRATION_DATABASE_URL: 'postgres://ledger2_migrator:placeholder@localhost/ledger2',
    };
    expect(siloServices(provisioningConfig.parse(env), env)).toEqual([
      {
        name: 'sample',
        migrations: 'examples/sample/migrations',
        migrationUrl: env.SAMPLE_MIGRATION_DATABASE_URL,
      },
      {
        name: 'ledger2',
        migrations: '/srv/ledger2/migrations',
        migrationUrl: env.LEDGER2_MIGRATION_DATABASE_URL,
      },
    ]);
  });

  it.each([
    ['an entry without a folder', 'sample=', /name=migrations folder/],
    ['an entry without a name', '=dir', /name=migrations folder/],
    ['an invalid name', 'Sample=dir', /name=migrations folder/],
    ['a name twice', 'sample=a,sample=b', /twice/],
    ['the tenancy service itself', 'tenancy=dir', /tenancy service/],
    ['a service without its migrator URL', 'other=dir', /OTHER_MIGRATION_DATABASE_URL/],
  ])('refuses %s', (_case, list, message) => {
    const env = {
      SAMPLE_MIGRATION_DATABASE_URL: 'postgresql://sample_migrator:placeholder@localhost/sample',
    };
    expect(() => siloServices({ SILO_SERVICES: list }, env)).toThrow(message);
  });

  it('never repeats a connection string in its errors', () => {
    const env = { OTHER_MIGRATION_DATABASE_URL: 'mysql://other:secret-placeholder@localhost/x' };
    expect(() => siloServices({ SILO_SERVICES: 'other=dir' }, env)).toThrow(
      'OTHER_MIGRATION_DATABASE_URL must be a PostgreSQL connection string.',
    );
  });
});
