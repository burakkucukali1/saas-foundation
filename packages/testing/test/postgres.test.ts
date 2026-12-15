import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  findRepositoryRoot,
  passwordVariable,
  pinRyukImage,
  readPostgresService,
  RYUK_IMAGE,
  servicesToProvision,
} from '../src/postgres.ts';

function withComposeFile(content: string, run: (root: string) => void): void {
  const root = mkdtempSync(path.join(tmpdir(), 'compose-'));
  try {
    mkdirSync(path.join(root, 'infra'));
    writeFileSync(path.join(root, 'infra', 'compose.yaml'), content);
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('readPostgresService', () => {
  it('takes the digest-pinned image and the password variables from infra/compose.yaml', () => {
    const service = readPostgresService(findRepositoryRoot());
    expect(service.image).toMatch(/^postgres:[\w.-]+@sha256:[0-9a-f]{64}$/);
    const passwords = Object.keys(service.environment).filter((name) => name.endsWith('_PASSWORD'));
    expect(passwords).toContain('POSTGRES_PASSWORD');
    expect(passwords).toContain('TENANCY_MIGRATOR_PASSWORD');
    expect(passwords).toContain('TENANCY_APP_PASSWORD');
    expect(passwords).toContain('KEYCLOAK_DB_PASSWORD');
  });
});

describe('readPostgresService with a malformed compose file', () => {
  it.each([
    ['no postgres service', 'services: {}\n', 'services.postgres'],
    [
      'an image without digest',
      'services:\n  postgres:\n    image: postgres:18\n    environment: {}\n',
      'must be pinned by digest',
    ],
    [
      'a list environment',
      'services:\n  postgres:\n    image: postgres:18@sha256:0000000000000000000000000000000000000000000000000000000000000000\n    environment: [A=1]\n',
      'services.postgres.environment',
    ],
  ])('rejects %s', (_case, content, message) => {
    withComposeFile(content, (root) => {
      expect(() => readPostgresService(root)).toThrow(message);
    });
  });
});

describe('RYUK_IMAGE', () => {
  it('pins the Testcontainers clean-up sidecar by digest', () => {
    expect(RYUK_IMAGE).toMatch(/^testcontainers\/ryuk:[\w.-]+@sha256:[0-9a-f]{64}$/);
  });

  it('overrides an image already set in the environment', () => {
    const env: NodeJS.ProcessEnv = { RYUK_CONTAINER_IMAGE: 'example.test/ryuk:latest' };
    pinRyukImage(env);
    expect(env['RYUK_CONTAINER_IMAGE']).toBe(RYUK_IMAGE);
  });
});

describe('passwordVariable', () => {
  it.each([
    ['tenancy_app', 'TENANCY_APP_PASSWORD'],
    ['audit_migrator', 'AUDIT_MIGRATOR_PASSWORD'],
    ['keycloak', 'KEYCLOAK_DB_PASSWORD'],
  ])('maps role %s to %s', (role, variable) => {
    expect(passwordVariable(role)).toBe(variable);
  });
});

describe('findRepositoryRoot', () => {
  it('fails clearly outside a pnpm workspace', () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'no-workspace-'));
    try {
      expect(() => findRepositoryRoot(outside)).toThrow('No pnpm-workspace.yaml');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('startTestPostgres options', () => {
  it.each(['Sample', 'sample_service', 'x', 'a-b', 'sample; DROP'])(
    'refuses the extra service name %s before starting a container',
    async (name) => {
      const { startTestPostgres } = await import('../src/postgres.ts');
      await expect(startTestPostgres({ extraServices: [name] })).rejects.toThrow(
        `Invalid extra service names: ${name}`,
      );
    },
  );

  // Provisioning would take over ownership of these databases (or of a service's own).
  it.each(['postgres', 'template0', 'template1', 'keycloak', 'pg'])(
    'refuses the reserved name %s before starting a container',
    async (name) => {
      const { startTestPostgres } = await import('../src/postgres.ts');
      await expect(startTestPostgres({ extraServices: [name] })).rejects.toThrow(
        `Reserved extra service names: ${name}`,
      );
    },
  );
});

describe('servicesToProvision', () => {
  const environment = { TENANCY_MIGRATOR_PASSWORD: 'x', TENANCY_APP_PASSWORD: 'x' };

  it('skips services infra/ provisions already, so a service may name itself', () => {
    expect(servicesToProvision(['tenancy', 'sample'], environment)).toEqual(['sample']);
  });

  it('refuses a name given twice', () => {
    expect(() => servicesToProvision(['sample', 'sample'], environment)).toThrow(
      'Duplicate extra service names: sample',
    );
  });
});
