// The optional Grafana Cloud export (docs/adr/0028), with the collector image, configuration and
// command of the local infrastructure. More collectors of the same image stand in for the other
// ends: "local" answers as tempo, loki and prometheus, and "cloud" accepts OTLP only with the
// fictional Basic credentials below. Each test has its own network and containers, all removed
// at its end.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { findRepositoryRoot, pinRyukImage, readComposeService } from '@workspace/testing';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

pinRyukImage();
const ROOT = findRepositoryRoot();
const IMAGE = readComposeService(ROOT, 'otel-collector').image;
const BASE_CONFIG = readFileSync(path.join(ROOT, 'infra', 'otel-collector', 'config.yaml'), 'utf8');
const CLOUD_CONFIG = readFileSync(
  path.join(ROOT, 'infra', 'otel-collector', 'grafana-cloud.yaml'),
  'utf8',
);
const overlay = z
  .object({
    services: z.object({ 'otel-collector': z.object({ command: z.array(z.string()) }) }),
  })
  .parse(parse(readFileSync(path.join(ROOT, 'infra', 'compose.grafana-cloud.yaml'), 'utf8')));
const EXPORTER_COMMAND = overlay.services['otel-collector'].command;

const INSTANCE_ID = '123456';
const TOKEN = 'fictional-grafana-cloud-token';
const READY = /Everything is ready/;
const SIGNALS = ['traces', 'logs', 'metrics'];

// The local ends, at the addresses config.yaml names. Debug exporters log every batch in detail,
// with its resource's service name.
const LOCAL_CONFIG = `
receivers:
  otlp/tempo:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
  otlp/loki:
    protocols:
      http:
        endpoint: 0.0.0.0:3100
        logs_url_path: /otlp/v1/logs
  otlp/prometheus:
    protocols:
      http:
        endpoint: 0.0.0.0:9090
        metrics_url_path: /api/v1/otlp/v1/metrics
exporters:
  debug/tempo: { verbosity: detailed }
  debug/loki: { verbosity: detailed }
  debug/prometheus: { verbosity: detailed }
service:
  pipelines:
    traces: { receivers: [otlp/tempo], exporters: [debug/tempo] }
    logs: { receivers: [otlp/loki], exporters: [debug/loki] }
    metrics: { receivers: [otlp/prometheus], exporters: [debug/prometheus] }
`;

// Grafana Cloud's OTLP gateway: one HTTP endpoint under /otlp, Basic authentication.
const CLOUD_FAKE_CONFIG = `
extensions:
  basic_auth/server:
    htpasswd:
      inline: |
        ${INSTANCE_ID}:${TOKEN}
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
        auth:
          authenticator: basic_auth/server
        traces_url_path: /otlp/v1/traces
        logs_url_path: /otlp/v1/logs
        metrics_url_path: /otlp/v1/metrics
exporters:
  debug/cloud-traces: { verbosity: detailed }
  debug/cloud-logs: { verbosity: detailed }
  debug/cloud-metrics: { verbosity: detailed }
service:
  extensions: [basic_auth/server]
  pipelines:
    traces: { receivers: [otlp], exporters: [debug/cloud-traces] }
    logs: { receivers: [otlp], exporters: [debug/cloud-logs] }
    metrics: { receivers: [otlp], exporters: [debug/cloud-metrics] }
`;

/** A started container with everything it logged so far. */
interface Watched {
  readonly container: StartedTestContainer;
  log(): string;
}

/** What one test started; stopped by afterEach. */
const started: {
  network?: StartedNetwork;
  streams: Readable[];
  containers: StartedTestContainer[];
} = { streams: [], containers: [] };

async function watch(container: GenericContainer): Promise<Watched> {
  const running = await container.start();
  started.containers.push(running);
  const stream = await running.logs();
  started.streams.push(stream);
  let text = '';
  stream.on('data', (chunk: Buffer | string) => {
    text += chunk.toString();
  });
  return { container: running, log: () => text };
}

function collector(network: StartedNetwork, config: string, aliases: string[]): GenericContainer {
  return new GenericContainer(IMAGE)
    .withNetwork(network)
    .withNetworkAliases(...aliases)
    .withCopyContentToContainer([
      { content: config, target: '/etc/otelcol/config.yaml', mode: 0o644 },
    ])
    .withCommand(['--config=/etc/otelcol/config.yaml'])
    .withWaitStrategy(Wait.forLogMessage(READY));
}

function exporter(network: StartedNetwork, endpoint: string, token: string): GenericContainer {
  return new GenericContainer(IMAGE)
    .withNetwork(network)
    .withCopyContentToContainer([
      { content: BASE_CONFIG, target: '/etc/otelcol/config.yaml', mode: 0o644 },
      { content: CLOUD_CONFIG, target: '/etc/otelcol/grafana-cloud.yaml', mode: 0o644 },
    ])
    .withEnvironment({
      GRAFANA_CLOUD_OTLP_ENDPOINT: endpoint,
      GRAFANA_CLOUD_INSTANCE_ID: INSTANCE_ID,
      GRAFANA_CLOUD_API_TOKEN: token,
    })
    .withCommand(EXPORTER_COMMAND)
    .withExposedPorts(4318)
    .withWaitStrategy(Wait.forLogMessage(READY));
}

interface Setup {
  readonly local: Watched;
  readonly cloud: Watched;
  readonly exporter: Watched;
}

/** A network with the local ends, the fake gateway, and the collector under test. */
async function setUp(options: { endpoint?: string; token?: string } = {}): Promise<Setup> {
  const network = await new Network().start();
  started.network = network;
  const [local, cloud] = await Promise.all([
    watch(collector(network, LOCAL_CONFIG, ['tempo', 'loki', 'prometheus'])),
    watch(collector(network, CLOUD_FAKE_CONFIG, ['grafana-cloud'])),
  ]);
  const exporting = await watch(
    exporter(network, options.endpoint ?? 'http://grafana-cloud:4318/otlp', options.token ?? TOKEN),
  );
  return { local, cloud, exporter: exporting };
}

afterEach(async () => {
  for (const stream of started.streams) stream.destroy();
  // Every container is stopped, and the network too, even if one stop fails; Ryuk reaps the rest.
  await Promise.allSettled(started.containers.map((container) => container.stop()));
  await started.network?.stop().catch(() => undefined);
  started.streams = [];
  started.containers = [];
  delete started.network;
});

function resource(probe: string): unknown {
  return { attributes: [{ key: 'service.name', value: { stringValue: probe } }] };
}

/**
 * One span, one log record and one gauge point, from the services `<probe>-traces`, `<probe>-logs`
 * and `<probe>-metrics`: an end's log then shows which signals reached it, even when batches of
 * different signals are logged interleaved.
 */
async function send(exporting: Watched, probe: string): Promise<void> {
  const container = exporting.container;
  const base = `http://${container.getHost()}:${String(container.getMappedPort(4318))}`;
  const now = `${String(Date.now())}000000`;
  const bodies: Record<string, unknown> = {
    traces: {
      resourceSpans: [
        {
          resource: resource(`${probe}-traces`),
          scopeSpans: [
            {
              spans: [
                {
                  traceId: '5b8efff798038103d269b633813fc60c',
                  spanId: 'eee19b7ec3c1b174',
                  name: 'probe',
                  kind: 1,
                  startTimeUnixNano: now,
                  endTimeUnixNano: now,
                },
              ],
            },
          ],
        },
      ],
    },
    logs: {
      resourceLogs: [
        {
          resource: resource(`${probe}-logs`),
          scopeLogs: [{ logRecords: [{ timeUnixNano: now, body: { stringValue: 'probe' } }] }],
        },
      ],
    },
    metrics: {
      resourceMetrics: [
        {
          resource: resource(`${probe}-metrics`),
          scopeMetrics: [
            {
              metrics: [
                { name: 'probe', gauge: { dataPoints: [{ asInt: '1', timeUnixNano: now }] } },
              ],
            },
          ],
        },
      ],
    },
  };
  for (const [signal, body] of Object.entries(bodies)) {
    const response = await post(`${base}/v1/${signal}`, JSON.stringify(body));
    expect(response.status, signal).toBe(200);
  }
}

/**
 * Posts, trying again when the connection itself fails: under the load of the whole
 * `test:integration` run, Docker's port forwarding reset one (ECONNRESET, 2026-12-28). An answer,
 * whatever its status, is returned as it is.
 */
async function post(url: string, body: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

/** The signals of `send(…, probe)` that an end logged as received. */
function receivedBy(watched: Watched, probe: string): Set<string> {
  const log = watched.log();
  return new Set(SIGNALS.filter((signal) => log.includes(`service.name: Str(${probe}-${signal})`)));
}

/** Log lines in which the Grafana Cloud exporter reports a 401 from the gateway. */
function refusedLines(watched: Watched): string[] {
  return watched
    .log()
    .split('\n')
    .filter((line) => line.includes('otlphttp/grafana_cloud') && /\b401\b/.test(line));
}

async function eventually(check: () => void, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

describe('the Grafana Cloud export of the collector (infra/otel-collector/grafana-cloud.yaml)', () => {
  it('sends traces, logs and metrics to Grafana Cloud with the credentials, and still to Tempo, Loki and Prometheus', async () => {
    const { local, cloud, exporter: exporting } = await setUp();
    await send(exporting, 'probe-right-token');

    await eventually(() => {
      expect(receivedBy(cloud, 'probe-right-token')).toEqual(new Set(SIGNALS));
      expect(receivedBy(local, 'probe-right-token')).toEqual(new Set(SIGNALS));
    });
    expect(refusedLines(exporting)).toEqual([]);
  });

  it('is refused by Grafana Cloud with a wrong token (401), while the local ends still receive', async () => {
    const { local, cloud, exporter: exporting } = await setUp({ token: 'wrong-fictional-token' });
    await send(exporting, 'probe-wrong-token');

    await eventually(() => {
      expect(receivedBy(local, 'probe-wrong-token')).toEqual(new Set(SIGNALS));
      expect(refusedLines(exporting).length).toBeGreaterThan(0);
    });
    expect(receivedBy(cloud, 'probe-wrong-token')).toEqual(new Set());
  });

  it('keeps accepting and delivering locally while Grafana Cloud is unreachable', async () => {
    // A name nobody answers to: every export to the cloud fails and is retried.
    const { local, exporter: exporting } = await setUp({
      endpoint: 'http://grafana-cloud-absent:4318/otlp',
    });
    for (const round of [1, 2, 3]) {
      await send(exporting, `probe-unreachable-${String(round)}`);
    }

    await eventually(() => {
      for (const round of [1, 2, 3]) {
        expect(receivedBy(local, `probe-unreachable-${String(round)}`)).toEqual(new Set(SIGNALS));
      }
      expect(exporting.log()).toMatch(/Exporting failed[^\n]*otlphttp\/grafana_cloud/);
    });
    // Unreachable is not refused: the 401 check of the test above is specific.
    expect(refusedLines(exporting)).toEqual([]);
  });
});
