// The provisioning script's own checks of EXTRA_SERVICES. They run before psql is called, so no
// database is needed; the full provisioning is covered by the integration tests (packages/db).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'infra',
  'postgres',
  'init',
  '10-service-databases.sh',
);

function provision(extraServices: string): { status: number | null; stderr: string } {
  // A minimal environment: no passwords, so a name that passed the checks would stop at the
  // missing-variables check, still before psql.
  const result = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: { PATH: process.env['PATH'], EXTRA_SERVICES: extraServices },
    timeout: 15_000,
  });
  return { status: result.status, stderr: result.stderr };
}

// Windows may resolve `bash` to WSL instead of Git Bash; the script runs on Linux (container, CI).
describe.skipIf(process.platform === 'win32')('10-service-databases.sh EXTRA_SERVICES', () => {
  it.each(['a-b', 'Sample', 'x', '*', 'sample;id'])('refuses the invalid name %j', (name) => {
    const { status, stderr } = provision(name);
    expect(status).toBe(1);
    expect(stderr).toContain(`Invalid service name in EXTRA_SERVICES: ${name}`);
  });

  it.each(['postgres', 'template0', 'template1', 'keycloak', 'tenancy', 'sample sample'])(
    'refuses the reserved, existing or repeated name %j',
    (names) => {
      const { status, stderr } = provision(names);
      expect(status).toBe(1);
      expect(stderr).toContain('Reserved or duplicate service name in EXTRA_SERVICES');
    },
  );

  it('accepts new names and goes on to check the password variables', () => {
    const { status, stderr } = provision('sample  other');
    expect(status).toBe(1);
    expect(stderr).toContain('Missing variables:');
    expect(stderr).toContain('SAMPLE_MIGRATOR_PASSWORD');
    expect(stderr).toContain('OTHER_APP_PASSWORD');
  });
});

const RABBITMQ_SCRIPT = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'infra',
  'rabbitmq',
  'provision.sh',
);

function provisionBroker(
  extraServices: string,
  defaultUser = 'root',
): { status: number | null; stderr: string } {
  // No passwords: names that pass the checks stop at the missing-variables check, before rabbitmqctl.
  const result = spawnSync('bash', [RABBITMQ_SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'],
      EXTRA_SERVICES: extraServices,
      RABBITMQ_DEFAULT_USER: defaultUser,
    },
    timeout: 15_000,
  });
  return { status: result.status, stderr: result.stderr };
}

describe.skipIf(process.platform === 'win32')('rabbitmq/provision.sh EXTRA_SERVICES', () => {
  it.each(['a-b', 'Sample', 'x', '*', 'sample;id'])('refuses the invalid name %j', (name) => {
    const { status, stderr } = provisionBroker(name);
    expect(status).toBe(1);
    expect(stderr).toContain(`Invalid service name in EXTRA_SERVICES: ${name}`);
  });

  it.each(['guest', 'root', 'tenancy', 'sample sample'])(
    'refuses the administrator, guest, existing or repeated name %j',
    (names) => {
      const { status, stderr } = provisionBroker(names);
      expect(status).toBe(1);
      expect(stderr).toContain('Reserved or duplicate service name in EXTRA_SERVICES');
    },
  );

  it('refuses an administrator named like one of the services', () => {
    const { status, stderr } = provisionBroker('', 'tenancy');
    expect(status).toBe(1);
    expect(stderr).toContain('Service name is the broker administrator or guest: tenancy');
  });

  it('accepts new names and goes on to check the password variables', () => {
    const { status, stderr } = provisionBroker('sample  other');
    expect(status).toBe(1);
    expect(stderr).toContain('Missing variables:');
    expect(stderr).toContain('RABBITMQ_SAMPLE_PASSWORD');
    expect(stderr).toContain('RABBITMQ_OTHER_PASSWORD');
  });
});
