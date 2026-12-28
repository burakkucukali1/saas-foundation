// The optional Grafana Cloud export (docs/adr/0028): when it is on, and that it leaves the local
// stack as it was. The export itself is tested against the real collector in
// packages/telemetry/test-integration/grafana-cloud-export.test.ts; the merged Compose result in
// test-integration/infra.test.ts.
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  assertGrafanaCloudStartable,
  composeArgs,
  composeContext,
  GRAFANA_CLOUD_COMPOSE_FILE,
  GRAFANA_CLOUD_KEYS,
  grafanaCloudExport,
} from '../src/infra/compose.ts';
import { infraPorts } from '../src/infra/ports.ts';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]): string => readFileSync(path.join(ROOT, ...parts), 'utf8');

const ALL = {
  GRAFANA_CLOUD_OTLP_ENDPOINT: 'https://otlp-gateway-prod-example.grafana.net/otlp',
  GRAFANA_CLOUD_INSTANCE_ID: '123456',
  GRAFANA_CLOUD_API_TOKEN: 'fictional-grafana-cloud-token',
};

function problemOf(values: Readonly<Record<string, string>>): string {
  const result = grafanaCloudExport(values);
  expect(result.on).toBe(false);
  return result.on ? '' : (result.problem ?? '');
}

describe('grafanaCloudExport', () => {
  it('is off, without a problem, without the keys and with all of them empty', () => {
    expect(grafanaCloudExport({})).toEqual({ on: false });
    expect(
      grafanaCloudExport({
        GRAFANA_CLOUD_OTLP_ENDPOINT: '',
        GRAFANA_CLOUD_INSTANCE_ID: ' ',
        GRAFANA_CLOUD_API_TOKEN: '',
      }),
    ).toEqual({ on: false });
  });

  it('is on with all three', () => {
    expect(grafanaCloudExport(ALL)).toEqual({ on: true });
  });

  it.each(GRAFANA_CLOUD_KEYS)(
    'is off with a problem when only %s is missing, naming it but no value',
    (key) => {
      const problem = problemOf({ ...ALL, [key]: '' });
      expect(problem).toContain(`${key} is empty`);
      for (const value of Object.values(ALL)) expect(problem).not.toContain(value);
    },
  );

  it.each([
    'http://otlp-gateway-prod-example.grafana.net/otlp',
    'https://123456:fictional@otlp-gateway-prod-example.grafana.net/otlp',
    'otlp-gateway-prod-example.grafana.net',
  ])('refuses the endpoint %s', (endpoint) => {
    expect(problemOf({ ...ALL, GRAFANA_CLOUD_OTLP_ENDPOINT: endpoint })).toContain(
      'must be an https URL',
    );
  });

  it('refuses a value with spaces around it, which Compose would pass on unchanged', () => {
    const problem = problemOf({
      ...ALL,
      GRAFANA_CLOUD_API_TOKEN: ' fictional-grafana-cloud-token',
    });
    expect(problem).toContain('GRAFANA_CLOUD_API_TOKEN has spaces');
    expect(problem).not.toContain('fictional-grafana-cloud-token');
  });

  it('stays off in CI even with all three', () => {
    expect(problemOf({ ...ALL, CI: 'true' })).toContain('stays off in CI');
  });
});

describe('composeContext', () => {
  let root = '';
  afterEach(() => {
    vi.unstubAllEnvs();
    if (root !== '') rmSync(root, { recursive: true, force: true });
    root = '';
  });

  function rootWithEnv(env: Readonly<Record<string, string>>): string {
    root = mkdtempSync(path.join(tmpdir(), 'grafana-cloud-context-'));
    copyFileSync(path.join(ROOT, 'project.config.json'), path.join(root, 'project.config.json'));
    const lines = Object.entries(env).map(([key, value]) => `${key}=${value}`);
    writeFileSync(path.join(root, '.env'), `${lines.join('\n')}\n`);
    return root;
  }

  function clearShell(): void {
    vi.stubEnv('CI', '');
    for (const key of GRAFANA_CLOUD_KEYS) vi.stubEnv(key, undefined);
  }

  it('turns the export on from the keys in .env', () => {
    clearShell();
    expect(composeContext(rootWithEnv(ALL)).grafanaCloud).toBe(true);
  });

  it('lets a value in the shell win over .env, as Compose does', () => {
    clearShell();
    vi.stubEnv('GRAFANA_CLOUD_API_TOKEN', '');
    const context = composeContext(rootWithEnv(ALL));
    expect(context.grafanaCloud).toBe(false);
    expect(context.grafanaCloudProblem).toContain('GRAFANA_CLOUD_API_TOKEN is empty');
  });

  it('does not throw on a half-set export, so that stopping the stack still works', () => {
    clearShell();
    const context = composeContext(rootWithEnv({ GRAFANA_CLOUD_INSTANCE_ID: '123456' }));
    expect(context.grafanaCloud).toBe(false);
    expect(context.grafanaCloudProblem).toBeDefined();
    expect(composeArgs(context, ['down'])).not.toContain(GRAFANA_CLOUD_COMPOSE_FILE);
  });
});

describe('assertGrafanaCloudStartable', () => {
  it('lets infra:up start with the export on or off, and stops it with the problem', () => {
    expect(() => {
      assertGrafanaCloudStartable({});
    }).not.toThrow();
    const problem = grafanaCloudExport({ ...ALL, GRAFANA_CLOUD_API_TOKEN: '' });
    expect(problem.on).toBe(false);
    expect(() => {
      assertGrafanaCloudStartable({
        ...(problem.on ? {} : { grafanaCloudProblem: problem.problem ?? '' }),
      });
    }).toThrow('GRAFANA_CLOUD_API_TOKEN is empty');
  });
});

describe('composeArgs with the Grafana Cloud export', () => {
  const context = {
    root: ROOT,
    config: { name: 'demo-product', scope: '@demo', displayName: 'Demo Product', portBase: 20000 },
    ports: infraPorts(20000),
  };

  it('adds the overlay after compose.yaml only when the export is on', () => {
    expect(composeArgs(context, ['up'])).not.toContain(GRAFANA_CLOUD_COMPOSE_FILE);
    expect(composeArgs({ ...context, grafanaCloud: false }, ['up'])).not.toContain(
      GRAFANA_CLOUD_COMPOSE_FILE,
    );
    const on = composeArgs({ ...context, grafanaCloud: true }, ['up']);
    expect(on.indexOf(GRAFANA_CLOUD_COMPOSE_FILE)).toBe(
      on.indexOf(path.join('infra', 'compose.yaml')) + 2,
    );
  });
});

const collectorService = z.object({
  command: z.array(z.string()),
  volumes: z.array(z.string()),
  environment: z.record(z.string(), z.string()).optional(),
});
const composeOverlay = z
  .object({ services: z.record(z.string(), collectorService) })
  .parse(parse(read('infra', 'compose.grafana-cloud.yaml')));
const composeBase = z
  .object({ services: z.object({ 'otel-collector': collectorService }) })
  .parse(parse(read('infra', 'compose.yaml'), { merge: true }));

const collectorConfig = z.object({
  extensions: z.record(z.string(), z.unknown()).optional(),
  service: z.object({
    extensions: z.array(z.string()).optional(),
    pipelines: z.record(z.string(), z.record(z.string(), z.array(z.string()))),
  }),
});
const base = collectorConfig.parse(parse(read('infra', 'otel-collector', 'config.yaml')));
const cloud = collectorConfig.parse(parse(read('infra', 'otel-collector', 'grafana-cloud.yaml')));

describe('infra/compose.grafana-cloud.yaml', () => {
  it('changes the collector only', () => {
    expect(Object.keys(composeOverlay.services)).toEqual(['otel-collector']);
  });

  it('passes the three keys from .env as required variables, and no other', () => {
    const environment = composeOverlay.services['otel-collector']?.environment ?? {};
    expect(environment).toEqual(
      Object.fromEntries(GRAFANA_CLOUD_KEYS.map((key) => [key, `\${${key}:?}`])),
    );
    const example = read('.env.example');
    for (const key of GRAFANA_CLOUD_KEYS) expect(example).toMatch(new RegExp(`^${key}=$`, 'm'));
  });

  it("keeps compose.yaml's collector command and adds the export after it, mounted read-only", () => {
    const collector = composeOverlay.services['otel-collector'];
    // Compose replaces the command: everything compose.yaml passes must be in the overlay too.
    expect(collector?.command).toEqual([
      ...composeBase.services['otel-collector'].command,
      '--config=/etc/otelcol/grafana-cloud.yaml',
    ]);
    expect(collector?.volumes).toEqual([
      './otel-collector/grafana-cloud.yaml:/etc/otelcol/grafana-cloud.yaml:ro',
    ]);
  });
});

describe('infra/otel-collector/grafana-cloud.yaml', () => {
  it('changes only the exporters of each pipeline: the local ones, then Grafana Cloud', () => {
    const names = Object.keys(base.service.pipelines);
    expect(Object.keys(cloud.service.pipelines).sort()).toEqual([...names].sort());
    for (const name of names) {
      // A list in the later file replaces the earlier one: receivers or processors here would
      // replace the local ones.
      expect(Object.keys(cloud.service.pipelines[name] ?? {})).toEqual(['exporters']);
      expect(cloud.service.pipelines[name]?.['exporters']).toEqual([
        ...(base.service.pipelines[name]?.['exporters'] ?? []),
        'otlphttp/grafana_cloud',
      ]);
    }
  });

  it('adds components only, never redefining one of the local configuration', () => {
    const raw = (file: string): Record<string, unknown> =>
      z.record(z.string(), z.unknown()).parse(parse(read('infra', 'otel-collector', file)));
    const local = raw('config.yaml');
    const export_ = raw('grafana-cloud.yaml');
    expect(Object.keys(export_).sort()).toEqual(['exporters', 'extensions', 'service']);
    for (const section of ['receivers', 'processors', 'exporters', 'extensions', 'connectors']) {
      const names = (value: unknown): string[] =>
        Object.keys(z.record(z.string(), z.unknown()).optional().parse(value) ?? {});
      const shared = names(export_[section]).filter((name) => names(local[section]).includes(name));
      expect(shared, section).toEqual([]);
    }
  });

  it('keeps the local extensions and adds its own', () => {
    expect(cloud.service.extensions).toEqual([
      ...(base.service.extensions ?? []),
      'basic_auth/grafana_cloud',
    ]);
  });

  it('leaves the local configuration without any Grafana Cloud setting', () => {
    expect(read('infra', 'otel-collector', 'config.yaml')).not.toMatch(
      /grafana_cloud|GRAFANA_CLOUD/,
    );
  });
});
