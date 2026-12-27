import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkCollectorConfig,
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

  it('accepts an external secret only when it is empty (docs/adr/0028)', () => {
    // GRAFANA_CLOUD_API_TOKEN is in EXTERNAL_SECRETS; other secret names still must be generated.
    expect(checkEnvExample('.env.example', 'OTHER_API_TOKEN=\n')).toHaveLength(1);
    expect(checkEnvExample('.env.example', 'GRAFANA_CLOUD_API_TOKEN=\n')).toEqual([]);
    expect(checkEnvExample('.env.example', 'GRAFANA_CLOUD_API_TOKEN=__GENERATE__')).toEqual([
      '.env.example: GRAFANA_CLOUD_API_TOKEN must be empty, not a value',
    ]);
    expect(checkEnvExample('.env.example', 'GRAFANA_CLOUD_API_TOKEN=fictional')).toHaveLength(1);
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
    '      POSTGRES_PASSWORD: 12345',
    "      - 'POSTGRES_PASSWORD=fictional-value'",
  ])('refuses a secret written into the file: %s', (line) => {
    const text = `services:\n  db:\n    environment:\n${line}\n`;
    expect(checkCompose('compose.yaml', text).join('\n')).toContain('POSTGRES_PASSWORD');
  });

  it('refuses a secret written into a YAML anchor that a service uses', () => {
    const text = [
      'x-env: &env',
      '  POSTGRES_PASSWORD: fictional-value',
      'services:',
      '  db:',
      '    environment: *env',
    ].join('\n');
    expect(checkCompose('compose.yaml', text).join('\n')).toContain('POSTGRES_PASSWORD');
  });

  it.each(['compose.yaml', 'compose.grafana-cloud.yaml'])(
    'passes the repository file infra/%s',
    (name) => {
      const file = path.join(ROOT, 'infra', name);
      expect(checkCompose(`infra/${name}`, readFileSync(file, 'utf8'))).toEqual([]);
    },
  );
});

describe('checkCollectorConfig', () => {
  it('accepts secrets taken from the environment', () => {
    const text = [
      'extensions:',
      '  basic_auth/example:',
      '    client_auth:',
      '      username: ${env:EXAMPLE_USER}',
      '      password: ${env:EXAMPLE_TOKEN}',
    ].join('\n');
    expect(checkCollectorConfig('example.yaml', text)).toEqual([]);
  });

  it.each([
    '      password: fictional-value',
    '      password: "${env:EXAMPLE_TOKEN}-suffix"',
    '      token: fictional-value',
    '      api_key: fictional-value',
  ])('refuses a literal secret: %s', (line) => {
    const text = ['extensions:', '  example:', '    client_auth:', line].join('\n');
    expect(checkCollectorConfig('example.yaml', text)).toHaveLength(1);
  });

  it.each(['config.yaml', 'grafana-cloud.yaml'])('passes the repository file %s', (name) => {
    const file = path.join(ROOT, 'infra', 'otel-collector', name);
    expect(checkCollectorConfig(name, readFileSync(file, 'utf8'))).toEqual([]);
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
    'TOKEN: ${{ secrets.GITHUB_TOKEN_EXTRA }}',
    'TOKEN: ${{ Secrets.EXAMPLE_TOKEN }}',
    'TOKEN: "\\u0024{{ secrets.EXAMPLE_TOKEN }}"',
    'secrets: inherit',
    "secrets: 'inherit'",
    'secrets: "inherit"',
  ])('refuses %s', (line) => {
    expect(checkWorkflowSecrets('ci.yml', `jobs:\n  a:\n    ${line}\n`)).not.toEqual([]);
  });

  it('matches secret names without regard to case, as GitHub does', () => {
    const text = 'jobs:\n  a:\n    env:\n      TOKEN: ${{ secrets.github_token }}\n';
    expect(checkWorkflowSecrets('ci.yml', text)).toEqual([]);
  });

  it('reads a secret named across lines of one expression', () => {
    const text =
      'jobs:\n  a:\n    env:\n      TOKEN: >-\n        ${{\n          secrets.EXAMPLE_TOKEN\n        }}\n';
    expect(checkWorkflowSecrets('ci.yml', text).join('\n')).toContain('secrets.EXAMPLE_TOKEN');
  });

  it.each(['ci.yml', 'release.yml'])('passes the repository workflow %s', (file) => {
    const text = readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8');
    expect(checkWorkflowSecrets(file, text)).toEqual([]);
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
    'certs/client.p12',
    'certs/client.pfx',
    'infra/secrets/x',
    'infra/secrets/nested/deeper/y',
  ])('refuses the tracked file %s', (file) => {
    expect(checkTrackedFiles([file])).toHaveLength(1);
  });
});
