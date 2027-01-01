import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { named, NORTH, signInAsAlice, unique } from './support.ts';

// Observability end to end (docs/adr/0017): the web app and the local services send traces and logs
// to the local collector, which forwards them to Tempo and Loki. These tests read both back through
// Grafana's data source proxy, with the local admin login that `pnpm web:e2e` passes in. A trace
// passes through span batches, the collector, the outbox and the broker before Tempo has it: each
// poll waits up to a minute, and a test up to three.

test.describe.configure({ timeout: 180_000 });

const grafana = {
  url: process.env['E2E_GRAFANA_URL'] ?? '',
  authorization: `Basic ${Buffer.from(
    `${process.env['E2E_GRAFANA_USER'] ?? ''}:${process.env['E2E_GRAFANA_PASSWORD'] ?? ''}`,
  ).toString('base64')}`,
};

/** A W3C trace context with a trace id this test chose, so it can look the trace up. */
function newTraceparent(): { traceId: string; traceparent: string } {
  const traceId = randomBytes(16).toString('hex');
  return { traceId, traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01` };
}

async function grafanaGet(path: string): Promise<unknown> {
  expect(grafana.url, 'E2E_GRAFANA_URL (run with pnpm web:e2e)').not.toBe('');
  const response = await fetch(`${grafana.url}${path}`, {
    headers: { authorization: grafana.authorization, accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Grafana answered ${String(response.status)} for ${path}`);
  return response.json();
}

/** Every value of `key` in the attribute lists of an OTLP JSON document. */
function attributeValues(document: unknown, key: string): Set<string> {
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    if ('key' in node && node.key === key && 'value' in node) {
      const value = node.value;
      if (typeof value === 'object' && value !== null && 'stringValue' in value) {
        found.add(String(value.stringValue));
      }
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(document);
  return found;
}

interface ServiceSpans {
  readonly service: string;
  readonly spanNames: readonly string[];
}

/** The span names of each service in an OTLP JSON trace (Tempo's v2 API). */
function spansByService(document: unknown): ServiceSpans[] {
  const found: ServiceSpans[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    if ('resource' in node && 'scopeSpans' in node) {
      const [service] = attributeValues(node.resource, 'service.name');
      const spanNames = JSON.stringify(node.scopeSpans).match(/"name":"[^"]*"/g) ?? [];
      found.push({
        service: String(service),
        spanNames: spanNames.map((entry) => entry.slice('"name":"'.length, -1)),
      });
      return;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(document);
  return found;
}

async function prometheus(query: string): Promise<{ metric: Record<string, string> }[]> {
  const body = await grafanaGet(
    `/api/datasources/proxy/uid/prometheus/api/v1/query?${new URLSearchParams({ query }).toString()}`,
  );
  if (typeof body !== 'object' || body === null || !('data' in body)) return [];
  const { data } = body;
  if (typeof data !== 'object' || data === null || !('result' in data)) return [];
  return Array.isArray(data.result) ? (data.result as { metric: Record<string, string> }[]) : [];
}

/** The trace from Tempo, once it holds spans of every expected service. */
async function traceWith(traceId: string, services: readonly string[]): Promise<unknown> {
  let trace: unknown;
  await expect
    .poll(
      async () => {
        trace = await grafanaGet(`/api/datasources/proxy/uid/tempo/api/v2/traces/${traceId}`);
        return [...attributeValues(trace, 'service.name')].sort();
      },
      { timeout: 60_000, intervals: [1000, 2000, 5000] },
    )
    .toEqual(expect.arrayContaining([...services]));
  return trace;
}

interface LokiStream {
  readonly stream: Record<string, string>;
  readonly values: readonly (readonly [string, string, ...unknown[]])[];
}

async function loki(query: string): Promise<LokiStream[]> {
  const end = BigInt(Date.now()) * 1_000_000n;
  const start = end - 15n * 60n * 1_000_000_000n;
  const parameters = new URLSearchParams({
    query,
    start: start.toString(),
    end: end.toString(),
    limit: '100',
  });
  const body = await grafanaGet(
    `/api/datasources/proxy/uid/loki/loki/api/v1/query_range?${parameters.toString()}`,
  );
  if (typeof body !== 'object' || body === null || !('data' in body)) return [];
  const { data } = body;
  if (typeof data !== 'object' || data === null || !('result' in data)) return [];
  return Array.isArray(data.result) ? (data.result as LokiStream[]) : [];
}

/**
 * The services that consume the access service's events locally (their decision caches) and so must
 * appear in the trace: those that `pnpm web:e2e` starts (tooling/scripts/src/web/local-services.ts).
 */
const TRACE_CONSUMERS: readonly string[] = [
  // >>> sample: `pnpm project:remove-sample` deletes this block
  'sample',
  // <<< sample
];

test('one request makes one trace across the web app, tenancy, access and a consumer, findable in Tempo and Loki by tenant', async ({
  page,
  baseURL,
}) => {
  if (TRACE_CONSUMERS.length === 0) {
    test.info().annotations.push({
      type: 'consumer',
      description: 'No service made from the template runs locally; the consumer is not checked.',
    });
  }
  await signInAsAlice(page, `/t/${NORTH.slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(NORTH.name);

  const created = await page.request.post(`/api/tenants/${NORTH.slug}/roles`, {
    headers: { origin: String(baseURL), 'content-type': 'application/json' },
    data: JSON.stringify({ names: named(unique('traced')), permissions: ['access.roles.read'] }),
  });
  expect(created.status()).toBe(201);
  const { id: roleId } = (await created.json()) as { id: string };

  // The traced request: deleting the role, which changes decisions, so the access service tells the
  // services that cache them.
  const { traceId, traceparent } = newTraceparent();
  const response = await page.request.delete(`/api/tenants/${NORTH.slug}/roles/${roleId}`, {
    headers: { origin: String(baseURL), traceparent },
  });
  if (response.status() !== 204) {
    // Leaves no role behind in the shared local data.
    await page.request.delete(`/api/tenants/${NORTH.slug}/roles/${roleId}`, {
      headers: { origin: String(baseURL) },
    });
  }
  expect(response.status()).toBe(204);

  // The role's change travels as access.role.changed.v1 from the outbox, through the broker, to the
  // consumer's decision cache: the same trace, from the click to the consumer.
  const trace = await traceWith(traceId, ['web', 'tenancy', 'access', ...TRACE_CONSUMERS]);
  const services = spansByService(trace);
  for (const consumer of TRACE_CONSUMERS) {
    const names = services
      .filter((entry) => entry.service === consumer)
      .flatMap((entry) => entry.spanNames);
    expect(names, consumer).toContain('process access event');
  }
  const tenantIds = attributeValues(trace, 'tenant.id');
  expect(tenantIds.size, 'the request and consumer spans carry one tenant').toBe(1);
  const [tenantId] = [...tenantIds];

  // Span names are metric labels too (Tempo's span metrics): no ids in them.
  const spanNames = services.flatMap((entry) => entry.spanNames);
  expect(spanNames.length).toBeGreaterThan(0);
  for (const name of spanNames) {
    expect(name).not.toContain(roleId);
    expect(name).not.toContain(String(tenantId));
  }

  // The request lines of tenancy and access are in Loki under the tenant and the same trace.
  await expect
    .poll(
      async () => {
        const streams = await loki(
          `{service_name=~"tenancy|access"} | tenantId="${String(tenantId)}" | trace_id="${traceId}"`,
        );
        return [...new Set(streams.map((stream) => stream.stream['service_name']))].sort();
      },
      { timeout: 60_000, intervals: [1000, 2000, 5000] },
    )
    .toEqual(['access', 'tenancy']);
});

test('secrets in a request stay out of Loki and Tempo', async () => {
  const accessUrl = process.env['ACCESS_URL'] ?? '';
  expect(accessUrl, 'ACCESS_URL (run with pnpm web:e2e)').not.toBe('');
  // Shaped like a JWT, so the redaction must recognise it; fictional, and signed by nobody.
  const secret = `eyJ${randomBytes(12).toString('base64url')}.eyJ${randomBytes(12).toString('base64url')}.${randomBytes(12).toString('base64url')}`;
  const { traceId, traceparent } = newTraceparent();
  const response = await fetch(
    `${accessUrl}/v1/tenants/7d0c6b1e-2f4a-4c1d-9a3e-5b6f7a8c9d0e/roles?access_token=${secret}`,
    {
      headers: { traceparent, 'x-request-id': secret, authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  expect(response.status).toBe(401);

  // The request is logged and traced, without the secret.
  let streams: LokiStream[] = [];
  await expect
    .poll(
      async () => {
        streams = await loki(`{service_name="access"} | trace_id="${traceId}"`);
        return streams.length;
      },
      { timeout: 60_000, intervals: [1000, 2000, 5000] },
    )
    .toBeGreaterThan(0);
  expect(JSON.stringify(streams)).toContain('[REDACTED]');
  expect(JSON.stringify(streams)).not.toContain(secret);
  expect(await loki(`{service_name="access"} |= "${secret.slice(0, 20)}"`)).toEqual([]);

  const trace = await traceWith(traceId, ['access']);
  expect(JSON.stringify(trace)).not.toContain(secret.slice(0, 20));
});

test("the web app's spans keep no query values, codes or tokens", async ({ request }) => {
  const { traceId, traceparent } = newTraceparent();
  const fictional = {
    code: `fictional-code-${randomBytes(8).toString('hex')}`,
    state: `fictional-state-${randomBytes(8).toString('hex')}`,
    token: `eyJ${randomBytes(12).toString('base64url')}.eyJ${randomBytes(12).toString('base64url')}.${randomBytes(12).toString('base64url')}`,
  };
  const callback = await request.get(
    `/auth/callback?code=${fictional.code}&state=${fictional.state}`,
    { headers: { traceparent }, maxRedirects: 0 },
  );
  expect(callback.status()).toBeGreaterThanOrEqual(300);
  const roles = await request.get(
    `/api/tenants/no-such-tenant/roles?access_token=${fictional.token}`,
    { headers: { traceparent } },
  );
  expect(roles.status()).toBe(401);

  // Both requests' spans have arrived before their absence is checked.
  let trace: unknown;
  await expect
    .poll(
      async () => {
        trace = await grafanaGet(`/api/datasources/proxy/uid/tempo/api/v2/traces/${traceId}`);
        const names = spansByService(trace)
          .filter((entry) => entry.service === 'web')
          .flatMap((entry) => entry.spanNames)
          .join('\n');
        return [names.includes('/auth/callback'), names.includes('/roles')];
      },
      { timeout: 60_000, intervals: [1000, 2000, 5000] },
    )
    .toEqual([true, true]);
  const exported = JSON.stringify(trace);
  for (const value of Object.values(fictional)) expect(exported).not.toContain(value.slice(0, 24));
});

test('Prometheus has the HTTP metrics the dashboard and the 5xx alert query, per service', async () => {
  // A request of its own, refused without a token, so the test does not depend on the others.
  const accessUrl = process.env['ACCESS_URL'] ?? '';
  expect(accessUrl, 'ACCESS_URL (run with pnpm web:e2e)').not.toBe('');
  const refused = await fetch(
    `${accessUrl}/v1/tenants/3a5c7e9b-1d3f-4b5d-8f7a-9c1e3a5c7e90/roles`,
    { signal: AbortSignal.timeout(10_000) },
  );
  expect(refused.status).toBe(401);
  await expect
    .poll(
      async () =>
        (
          await prometheus(
            'sum by (job) (http_server_request_duration_seconds_count{job="saas-foundation/access"})',
          )
        ).map((series) => series.metric['job']),
      { timeout: 90_000, intervals: [2000, 5000] },
    )
    // The project's name is every service's namespace (docs/adr/0032), so the job is <name>/<service>.
    .toEqual(['saas-foundation/access']);

  const rule = await grafanaGet('/api/v1/provisioning/alert-rules/server-errors-high');
  const query =
    typeof rule === 'object' && rule !== null && 'data' in rule && Array.isArray(rule.data)
      ? (rule.data as { refId: string; model: { expr?: string } }[]).find(
          (item) => item.refId === 'A',
        )?.model.expr
      : undefined;
  expect(query, 'the 5xx rule has a query A').toBeDefined();
  // A rate needs two exports of the metric (every 15 s locally).
  await expect
    .poll(async () => (await prometheus(String(query))).map((series) => series.metric['job']), {
      timeout: 90_000,
      intervals: [2000, 5000],
    })
    .toContain('saas-foundation/access');

  // The labels the 5xx rule and the latency panel select on exist. The 401 of this test reaches
  // Prometheus with the next export (every 15 s locally): earlier tests may have made the access
  // series exist already, so the polls above can pass before it.
  await expect
    .poll(
      async () =>
        (
          await prometheus(
            'count by (http_response_status_code) (http_server_request_duration_seconds_count{job="saas-foundation/access"})',
          )
        ).map((series) => series.metric['http_response_status_code']),
      { timeout: 90_000, intervals: [2000, 5000] },
    )
    .toContain('401');
  expect(
    (await prometheus('http_server_request_duration_seconds_bucket{job="saas-foundation/access"}'))
      .length,
  ).toBeGreaterThan(0);
});

test('Prometheus sees the dead-letter queue of a running consumer, which the alert watches', async () => {
  // The access service declares its consumer's queues on start (docs/adr/0012).
  const query = String.raw`rabbitmq_detailed_queue_messages{queue=~"access\\..+\\.dlq"}`;
  await expect
    .poll(
      async () =>
        JSON.stringify(
          await grafanaGet(
            `/api/datasources/proxy/uid/prometheus/api/v1/query?${new URLSearchParams({ query }).toString()}`,
          ),
        ),
      { timeout: 60_000, intervals: [2000, 5000] },
    )
    .toMatch(/"queue":"access\.[^"]+\.dlq"/);
});
