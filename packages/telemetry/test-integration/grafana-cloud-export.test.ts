// The optional Grafana Cloud export (docs/adr/0028), with the collector image, configuration and
// command of the local infrastructure. Two more collectors of the same image stand in for the other
// ends: "local" answers as tempo, loki and prometheus, and "cloud" accepts OTLP only with the
// fictional Basic credentials below. Every container and the network are removed afterwards.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { findRepositoryRoot, pinRyukImage, readComposeService } from '@workspace/testing';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

// The local ends, at the addresses config.yaml names. Each signal goes to its own debug exporter,
// so the log says which end received what.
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
  debug/tempo: {}
  debug/loki: {}
  debug/prometheus: {}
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
  debug/cloud-traces: {}
  debug/cloud-logs: {}
  debug/cloud-metrics: {}
service:
  extensions: [basic_auth/server]
  pipelines:
    traces: { receivers: [otlp], exporters: [debug/cloud-traces] }
    logs: { receivers: [otlp], exporters: [debug/cloud-logs] }
    metrics: { receivers: [otlp], exporters: [debug/cloud-metrics] }
`;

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

async function startExporter(
  network: StartedNetwork,
  token: string,
): Promise<StartedTestContainer> {
  return new GenericContainer(IMAGE)
    .withNetwork(network)
    .withCopyContentToContainer([
      { content: BASE_CONFIG, target: '/etc/otelcol/config.yaml', mode: 0o644 },
      { content: CLOUD_CONFIG, target: '/etc/otelcol/grafana-cloud.yaml', mode: 0o644 },
    ])
    .withEnvironment({
      GRAFANA_CLOUD_OTLP_ENDPOINT: 'http://grafana-cloud:4318/otlp',
      GRAFANA_CLOUD_INSTANCE_ID: INSTANCE_ID,
      GRAFANA_CLOUD_API_TOKEN: token,
    })
    .withCommand(EXPORTER_COMMAND)
    .withExposedPorts(4318)
    .withWaitStrategy(Wait.forLogMessage(READY))
    .start();
}

function resource(probe: string): unknown {
  return { attributes: [{ key: 'service.name', value: { stringValue: probe } }] };
}

/** One span, one log record and one gauge point, each from the service `probe`. */
async function send(exporter: StartedTestContainer, probe: string): Promise<void> {
  const base = `http://${exporter.getHost()}:${String(exporter.getMappedPort(4318))}`;
  const now = `${String(Date.now())}000000`;
  const bodies: Record<string, unknown> = {
    traces: {
      resourceSpans: [
        {
          resource: resource(probe),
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
          resource: resource(probe),
          scopeLogs: [{ logRecords: [{ timeUnixNano: now, body: { stringValue: 'probe' } }] }],
        },
      ],
    },
    metrics: {
      resourceMetrics: [
        {
          resource: resource(probe),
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
    const response = await fetch(`${base}/v1/${signal}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status, signal).toBe(200);
  }
}

async function logsOf(container: StartedTestContainer): Promise<string> {
  const stream = await container.logs();
  let text = '';
  await new Promise<void>((resolve) => {
    stream.on('data', (chunk: Buffer | string) => {
      text += chunk.toString();
    });
    stream.on('end', () => {
      resolve();
    });
    // The stream follows the container; what it has after a moment is enough.
    setTimeout(resolve, 1000);
  });
  return text;
}

/** The debug exporters that logged a batch, e.g. ['debug/tempo', 'debug/loki']. */
async function receivedBy(container: StartedTestContainer): Promise<Set<string>> {
  const names = new Set<string>();
  for (const match of (await logsOf(container)).matchAll(
    /"otelcol\.component\.id":\s*"([^"]+)"/g,
  )) {
    if (match[1]?.startsWith('debug/') === true) names.add(match[1]);
  }
  return names;
}

async function eventually(check: () => Promise<void>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

describe('the Grafana Cloud export of the collector (infra/otel-collector/grafana-cloud.yaml)', () => {
  let network: StartedNetwork;
  let local: StartedTestContainer;
  let cloud: StartedTestContainer;
  /** Every container started, stopped once at the end. */
  const started: StartedTestContainer[] = [];

  beforeAll(async () => {
    network = await new Network().start();
    [local, cloud] = await Promise.all([
      collector(network, LOCAL_CONFIG, ['tempo', 'loki', 'prometheus']).start(),
      collector(network, CLOUD_FAKE_CONFIG, ['grafana-cloud']).start(),
    ]);
    started.push(local, cloud);
  });

  afterAll(async () => {
    await Promise.all(started.map((container) => container.stop()));
    // Undefined only when beforeAll failed before the network was up.
    await (network as StartedNetwork | undefined)?.stop();
  });

  it('sends traces, logs and metrics to Grafana Cloud with the credentials, and still to Tempo, Loki and Prometheus', async () => {
    const exporter = await startExporter(network, TOKEN);
    started.push(exporter);
    await send(exporter, 'probe-right-token');

    await eventually(async () => {
      expect(await receivedBy(cloud)).toEqual(
        new Set(['debug/cloud-traces', 'debug/cloud-logs', 'debug/cloud-metrics']),
      );
      expect(await receivedBy(local)).toEqual(
        new Set(['debug/tempo', 'debug/loki', 'debug/prometheus']),
      );
    });
  });

  it('is refused by Grafana Cloud with a wrong token, while the local ends still receive', async () => {
    // A fresh pair of ends, so that the first test's batches do not count.
    const [freshLocal, freshCloud] = await Promise.all([
      collector(network, LOCAL_CONFIG, ['tempo', 'loki', 'prometheus']).start(),
      collector(network, CLOUD_FAKE_CONFIG, ['grafana-cloud']).start(),
    ]);
    // The first pair goes, or the names would resolve to both.
    await Promise.all([local.stop(), cloud.stop()]);
    started.splice(0, started.length, ...started.filter((c) => c !== local && c !== cloud));
    started.push(freshLocal, freshCloud);
    [local, cloud] = [freshLocal, freshCloud];

    const exporter = await startExporter(network, 'wrong-fictional-token');
    started.push(exporter);
    await send(exporter, 'probe-wrong-token');

    await eventually(async () => {
      expect(await receivedBy(local)).toEqual(
        new Set(['debug/tempo', 'debug/loki', 'debug/prometheus']),
      );
    });
    await eventually(async () => {
      expect(await logsOf(exporter)).toMatch(
        /otlphttp\/grafana_cloud[\s\S]*401|401[\s\S]*otlphttp\/grafana_cloud/,
      );
    });
    expect(await receivedBy(cloud)).toEqual(new Set());
  });
});
