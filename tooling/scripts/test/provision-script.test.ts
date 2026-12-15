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
