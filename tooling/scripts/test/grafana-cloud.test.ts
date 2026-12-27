// The optional Grafana Cloud export (docs/adr/0028): when it is on, and that it leaves the local
// stack as it was. The export itself is tested against the real collector in
// packages/telemetry/test-integration/grafana-cloud-export.test.ts.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  composeArgs,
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

describe('grafanaCloudExport', () => {
  it('is off without the keys, and with all of them empty', () => {
    expect(grafanaCloudExport({})).toBe(false);
    expect(
      grafanaCloudExport({
        GRAFANA_CLOUD_OTLP_ENDPOINT: '',
        GRAFANA_CLOUD_INSTANCE_ID: ' ',
        GRAFANA_CLOUD_API_TOKEN: '',
      }),
    ).toBe(false);
  });

  it('is on with all three', () => {
    expect(grafanaCloudExport(ALL)).toBe(true);
  });

  it.each(GRAFANA_CLOUD_KEYS)('stops when only %s is missing, naming it but no value', (key) => {
    const values = { ...ALL, [key]: '' };
    let message = '';
    try {
      grafanaCloudExport(values);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain(`${key} is empty`);
    for (const value of Object.values(ALL)) expect(message).not.toContain(value);
  });

  it.each([
    'http://otlp-gateway-prod-example.grafana.net/otlp',
    'https://123456:fictional@otlp-gateway-prod-example.grafana.net/otlp',
    'otlp-gateway-prod-example.grafana.net',
  ])('refuses the endpoint %s', (endpoint) => {
    expect(() => grafanaCloudExport({ ...ALL, GRAFANA_CLOUD_OTLP_ENDPOINT: endpoint })).toThrow(
      'must be an https URL',
    );
  });
});

describe('composeArgs with the Grafana Cloud export', () => {
  const context = {
    root: ROOT,
    config: { name: 'demo-product', scope: '@demo', portBase: 20000 },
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

const composeOverlay = z
  .object({
    services: z.record(
      z.string(),
      z.object({
        command: z.array(z.string()),
        volumes: z.array(z.string()),
        environment: z.record(z.string(), z.string()),
      }),
    ),
  })
  .parse(parse(read('infra', 'compose.grafana-cloud.yaml')));

const pipelines = z.object({
  service: z.object({
    pipelines: z.record(z.string(), z.object({ exporters: z.array(z.string()) })),
  }),
});
const base = pipelines.parse(parse(read('infra', 'otel-collector', 'config.yaml')));
const cloud = pipelines.parse(parse(read('infra', 'otel-collector', 'grafana-cloud.yaml')));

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

  it('loads the local configuration first and mounts the export read-only', () => {
    const collector = composeOverlay.services['otel-collector'];
    expect(collector?.command).toEqual([
      '--config=/etc/otelcol/config.yaml',
      '--config=/etc/otelcol/grafana-cloud.yaml',
    ]);
    expect(collector?.volumes).toEqual([
      './otel-collector/grafana-cloud.yaml:/etc/otelcol/grafana-cloud.yaml:ro',
    ]);
  });
});

describe('infra/otel-collector/grafana-cloud.yaml', () => {
  it('keeps every local exporter of each pipeline and adds Grafana Cloud', () => {
    const names = Object.keys(base.service.pipelines);
    expect(Object.keys(cloud.service.pipelines).sort()).toEqual([...names].sort());
    for (const name of names) {
      expect(cloud.service.pipelines[name]?.exporters).toEqual([
        ...(base.service.pipelines[name]?.exporters ?? []),
        'otlphttp/grafana_cloud',
      ]);
    }
  });

  it('leaves the local configuration without any Grafana Cloud setting', () => {
    expect(read('infra', 'otel-collector', 'config.yaml')).not.toMatch(
      /grafana_cloud|GRAFANA_CLOUD/,
    );
  });
});
