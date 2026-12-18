import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkCompose,
  checkEnvExample,
  checkTrackedFiles,
  checkWorkflowSecrets,
} from '../src/ci/secret-sources.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

describe('checkEnvExample', () => {
  it('accepts generated secrets and literal settings that are not secrets', () => {
    const text = 'EXAMPLE_APP_PASSWORD=__GENERATE__\nEXAMPLE_ADMIN_USER=admin\n# A comment\n';
    expect(checkEnvExample('.env.example', text)).toEqual([]);
  });

  it.each([
    'EXAMPLE_PASSWORD=fictional-value',
    'EXAMPLE_CLIENT_SECRET=x',
    'EXAMPLE_API_TOKEN=',
    'EXAMPLE_SECRET_KEY=abc',
    'EXAMPLE_SIGNING_KEY=abc',
  ])('refuses a value for a secret: %s', (line) => {
    expect(checkEnvExample('.env.example', line)).toHaveLength(1);
  });

  it('passes the repository example file', () => {
    expect(
      checkEnvExample('.env.example', readFileSync(path.join(ROOT, '.env.example'), 'utf8')),
    ).toEqual([]);
  });
});

describe('checkCompose', () => {
  it('accepts secrets taken from .env as required variables', () => {
    const text = [
      'services:',
      '  db:',
      '    environment:',
      '      POSTGRES_PASSWORD: ${EXAMPLE_PASSWORD:?}',
      '      POSTGRES_USER: postgres',
      '  broker:',
      '    environment:',
      '      - BROKER_PASSWORD=${EXAMPLE_BROKER_PASSWORD:?}',
    ].join('\n');
    expect(checkCompose('compose.yaml', text)).toEqual([]);
  });

  it.each([
    '      POSTGRES_PASSWORD: fictional-value',
    '      POSTGRES_PASSWORD: ${EXAMPLE_PASSWORD:-fallback}',
    '      POSTGRES_PASSWORD: ${EXAMPLE_PASSWORD}',
    '      - POSTGRES_PASSWORD=fictional-value',
  ])('refuses a secret written into the file: %s', (line) => {
    const text = `services:\n  db:\n    environment:\n${line}\n`;
    expect(checkCompose('compose.yaml', text).join('\n')).toContain('POSTGRES_PASSWORD');
  });

  it('passes the repository Compose file', () => {
    const file = path.join(ROOT, 'infra', 'compose.yaml');
    expect(checkCompose('infra/compose.yaml', readFileSync(file, 'utf8'))).toEqual([]);
  });
});

describe('checkWorkflowSecrets', () => {
  it('accepts GITHUB_TOKEN and the word secrets outside expressions', () => {
    const text = [
      '# The local secrets here are throwaway.',
      'env:',
      '  GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    ].join('\n');
    expect(checkWorkflowSecrets('release.yml', text)).toEqual([]);
  });

  it.each([
    'TOKEN: ${{ secrets.EXAMPLE_REGISTRY_TOKEN }}',
    'ALL: ${{ toJSON(secrets) }}',
    "PICK: ${{ secrets['GITHUB_TOKEN'] }}",
    'secrets: inherit',
  ])('refuses %s', (line) => {
    expect(checkWorkflowSecrets('ci.yml', `jobs:\n  a:\n    ${line}\n`)).not.toEqual([]);
  });
});

describe('checkTrackedFiles', () => {
  it('accepts ordinary files and the example environment file', () => {
    expect(
      checkTrackedFiles([
        '.env.example',
        'apps/web/.env.example',
        'src/keys.ts',
        'docs/secrets.md',
      ]),
    ).toEqual([]);
  });

  it.each([
    '.env',
    '.env.local',
    'apps/web/.env.production',
    'certs/server.pem',
    'a\\b.key',
    'infra/secrets/x',
  ])('refuses the tracked file %s', (file) => {
    expect(checkTrackedFiles([file])).toHaveLength(1);
  });
});
