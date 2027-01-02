import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { withHeartbeat } from '../src/broker.ts';
import { createLogger } from '@workspace/logger';
import { eventHandler, PermanentEventError, startConsumer } from '../src/consumer.ts';
import {
  EVENT_TYPE,
  EventEnvelopeError,
  MAX_MESSAGE_BYTES,
  MAX_PAYLOAD_BYTES,
  parseEnvelope,
  type EventEnvelope,
} from '../src/envelope.ts';
import { recordInInbox } from '../src/inbox.ts';
import { enqueueEvent, EventRuleError } from '../src/outbox.ts';
import { MAX_CONFIRM_TIMEOUT_MS, startOutboxRelay } from '../src/relay.ts';
import { assertBrokerUser, consumerTopology } from '../src/topology.ts';
import { traceHeaders } from '../src/tracing.ts';

const TENANT = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c05';

function envelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: randomUUID(),
    type: 'tenancy.tenant.provisioned.v1',
    tenantId: TENANT,
    correlationId: 'req-1',
    occurredAt: '2026-12-15T10:00:00.000Z',
    payload: { anything: true },
    ...overrides,
  };
}

/** Records the queries of enqueueEvent instead of sending them. */
function recordingClient(): { client: pg.ClientBase; queries: unknown[][] } {
  const queries: unknown[][] = [];
  const client = {
    query: (text: string, values: unknown[]) => {
      queries.push([text, values]);
      return Promise.resolve({ rows: [], rowCount: 1 });
    },
  } as unknown as pg.ClientBase;
  return { client, queries };
}

describe('event types', () => {
  it.each([
    'tenancy.tenant.provisioned.v1',
    'access.role-assignment.revoked.v12',
    'sample.note.created.v1',
  ])('accepts %s', (type) => {
    expect(EVENT_TYPE.test(type)).toBe(true);
  });

  it.each([
    'tenancy.provisioned.v1', // no entity
    'tenancy.tenant.provisioned', // no version
    'tenancy.tenant.provisioned.v0',
    'Tenancy.tenant.provisioned.v1',
    'tenancy.tenant.provisioned.v1.extra-',
    'tenancy.*.provisioned.v1', // wildcards would subscribe to more than one type
    'tenancy.#.v1',
    't.tenant.provisioned.v1', // service names have at least two characters
  ])('refuses %s', (type) => {
    expect(EVENT_TYPE.test(type)).toBe(false);
  });
});

describe('recordInInbox', () => {
  it('refuses an empty event type, which would count for every type', async () => {
    const { client, queries } = recordingClient();
    await expect(
      recordInInbox(client, {
        tenantId: TENANT,
        consumer: 'sample.events',
        messageId: randomUUID(),
        eventType: '',
      }),
    ).rejects.toThrow('event type');
    expect(queries).toEqual([]);
  });
});

describe('the message size limit', () => {
  it('leaves room for the envelope around the largest payload', async () => {
    const { client } = recordingClient();
    // The longest type a routing key can carry (255 bytes), and the longest correlation id.
    const type = `sample.${'n'.repeat(63)}.${'n'.repeat(63)}.${'n'.repeat(63)}.${'n'.repeat(53)}.v1`;
    const event = await enqueueEvent(client, {
      type,
      tenantId: TENANT,
      correlationId: 'c'.repeat(128),
      payload: 'x'.repeat(MAX_PAYLOAD_BYTES - 2),
    });
    expect(type).toHaveLength(255);
    expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
  });
});

describe('parseEnvelope', () => {
  it('returns a valid envelope', () => {
    const value = envelope();
    expect(parseEnvelope(Buffer.from(JSON.stringify(value)))).toEqual(value);
  });

  it.each([
    ['not JSON', Buffer.from('{')],
    ['an array', Buffer.from('[]')],
    ['a missing tenant', Buffer.from(JSON.stringify(envelope({ tenantId: undefined })))],
    ['a tenant that is not a UUID', Buffer.from(JSON.stringify(envelope({ tenantId: 'acme' })))],
    ['an invalid type', Buffer.from(JSON.stringify(envelope({ type: 'tenancy.#' })))],
    [
      'an invalid correlation id',
      Buffer.from(JSON.stringify(envelope({ correlationId: 'has space' }))),
    ],
    ['an unknown field', Buffer.from(JSON.stringify(envelope({ extra: 1 })))],
  ])('refuses %s', (_case, body) => {
    expect(() => parseEnvelope(body)).toThrow(EventEnvelopeError);
  });

  it('names the invalid fields without echoing their values', () => {
    const body = Buffer.from(JSON.stringify(envelope({ tenantId: 'secret-value' })));
    expect(() => parseEnvelope(body)).toThrow('Invalid event envelope (tenantId).');
  });
});

describe('enqueueEvent', () => {
  const event = {
    type: 'sample.note.created.v1',
    tenantId: TENANT,
    correlationId: 'req-42',
    payload: { noteId: 'n-1' },
  };

  it('writes one outbox row with parameters and returns the envelope', async () => {
    const { client, queries } = recordingClient();
    const written = await enqueueEvent(client, {
      ...event,
      id: '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e06',
      occurredAt: new Date('2026-12-15T10:00:00Z'),
    });
    expect(written).toEqual({
      id: '0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e06',
      type: event.type,
      tenantId: TENANT,
      correlationId: 'req-42',
      occurredAt: '2026-12-15T10:00:00.000Z',
      payload: { noteId: 'n-1' },
    });
    expect(queries).toHaveLength(1);
    const [text, values] = queries[0] ?? [];
    expect(text).toMatch(/^INSERT INTO outbox/);
    expect(values).toEqual([
      TENANT,
      written.id,
      event.type,
      '{"noteId":"n-1"}',
      'req-42',
      '{}',
      '2026-12-15T10:00:00.000Z',
    ]);
  });

  it('writes the tenant id in lower case, as PostgreSQL and the consumers compare it', async () => {
    const { client, queries } = recordingClient();
    const written = await enqueueEvent(client, { ...event, tenantId: TENANT.toUpperCase() });
    expect(written.tenantId).toBe(TENANT);
    const [, values] = queries[0] ?? [];
    expect(values).toEqual([
      TENANT,
      written.id,
      event.type,
      expect.any(String),
      'req-42',
      '{}',
      expect.any(String),
    ]);
  });

  it.each([
    ['an invalid type', { type: 'sample.created' }],
    ['an invalid correlation id', { correlationId: 'a b' }],
    ['a payload that is not JSON data', { payload: undefined }],
    ['a payload that cannot be serialized', { payload: { count: 1n } }],
    ['a payload over the size limit', { payload: 'x'.repeat(MAX_PAYLOAD_BYTES) }],
    ['a large number written with an exponent', { payload: { amount: 1e21 } }],
    ['a small number written with an exponent', { payload: { ratio: 1e-7 } }],
  ])('refuses %s before writing', async (_case, change) => {
    const { client, queries } = recordingClient();
    await expect(enqueueEvent(client, { ...event, ...change })).rejects.toThrow(EventRuleError);
    expect(queries).toEqual([]);
  });
});

describe('consumerTopology', () => {
  it('names the queues after the service and consumer', () => {
    expect(
      consumerTopology({
        service: 'access',
        consumer: 'tenant-cache',
        eventTypes: ['tenancy.tenant.suspended.v1', 'tenancy.tenant.provisioned.v1'],
        retryDelayMs: 5000,
      }),
    ).toEqual({
      directExchange: 'access.direct',
      queue: 'access.tenant-cache',
      retryQueue: 'access.tenant-cache.retry',
      deadLetterQueue: 'access.tenant-cache.dlq',
      eventTypes: ['tenancy.tenant.provisioned.v1', 'tenancy.tenant.suspended.v1'],
      retryDelayMs: 5000,
    });
  });

  it.each([
    [{ service: 'Access' }, 'Invalid service name'],
    [{ service: 'events' }, ''], // a valid name: its queues are still events.<consumer>…
    [{ consumer: 'a.b' }, 'Invalid consumer name'],
    [{ eventTypes: [] }, 'handles no event types'],
    [{ eventTypes: ['tenancy.#'] }, 'Invalid event types'],
    [{ retryDelayMs: 0 }, 'retryDelayMs'],
  ])('checks its input: %j', (change, message) => {
    const create = (): unknown =>
      consumerTopology({
        service: 'access',
        consumer: 'c',
        eventTypes: ['tenancy.tenant.provisioned.v1'],
        retryDelayMs: 1000,
        ...change,
      });
    if (message === '') expect(create).not.toThrow();
    else expect(create).toThrow(message);
  });
});

describe('eventHandler', () => {
  const received = { ...(envelope({ payload: { count: 2 } }) as EventEnvelope) };
  // The handlers under test touch neither the client nor the logger.
  const handlerContext = { client: undefined as never, logger: undefined as never };

  it('passes the parsed payload to the handler', async () => {
    const seen: unknown[] = [];
    const handler = eventHandler(z.object({ count: z.number() }), (event) => {
      seen.push(event.payload);
      return Promise.resolve();
    });
    await handler.process(received, handlerContext);
    expect(seen).toEqual([{ count: 2 }]);
  });

  it('turns a payload that does not match the schema into a permanent error', async () => {
    const handler = eventHandler(z.object({ count: z.string() }), () => Promise.resolve());
    await expect(handler.process(received, handlerContext)).rejects.toThrow(PermanentEventError);
  });
});

describe('broker URL and headers', () => {
  it('accepts only a broker URL whose user is the service', () => {
    expect(() => {
      assertBrokerUser('amqp://sample:placeholder@localhost:5672', 'sample');
    }).not.toThrow();
    for (const url of [
      'amqp://tenancy:placeholder@localhost:5672',
      'amqp://localhost:5672',
      'amqp://sample2:placeholder@localhost:5672',
      'not a url',
    ]) {
      expect(() => {
        assertBrokerUser(url, 'sample');
      }).toThrow(/broker user of the service sample/);
    }
  });

  it('adds a heartbeat unless the URL has one', () => {
    expect(withHeartbeat('amqp://u:p@localhost:5672')).toBe(
      'amqp://u:p@localhost:5672?heartbeat=15',
    );
    expect(withHeartbeat('amqps://u:p@broker/vhost?heartbeat=30')).toBe(
      'amqps://u:p@broker/vhost?heartbeat=30',
    );
  });

  it('refuses other schemes', () => {
    expect(() => withHeartbeat('http://localhost')).toThrow('amqp://');
    expect(() => withHeartbeat('not a url')).toThrow('amqp://');
  });

  it('takes only string trace headers of bounded length from a message', () => {
    expect(
      traceHeaders({
        traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
        tracestate: 42,
        'x-other': 'ignored',
      }),
    ).toEqual({ traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' });
    expect(traceHeaders({ traceparent: 'x'.repeat(513) })).toEqual({});
    expect(traceHeaders(undefined)).toEqual({});
  });
});

describe('relay and consumer options', () => {
  // These are refused before any connection, so no pool or broker is needed.
  const logger = createLogger({ name: 'messaging-test', level: 'silent' });
  const url = 'amqp://sample:placeholder@localhost:5672';

  it.each([
    ['an invalid service name', { service: 'Sample' }, /Invalid service name/],
    [
      'a broker user of another service',
      { broker: { url: 'amqp://tenancy:p@localhost:5672' } },
      /broker user of the service sample/,
    ],
    [
      'a confirm timeout near the idle-in-transaction timeout',
      { broker: { url, confirmTimeoutMs: MAX_CONFIRM_TIMEOUT_MS + 1 } },
      /confirmTimeoutMs/,
    ],
    ['a confirm timeout of zero', { broker: { url, confirmTimeoutMs: 0 } }, /confirmTimeoutMs/],
    [
      'a confirm timeout that is no number',
      { broker: { url, confirmTimeoutMs: Number.NaN } },
      /confirmTimeoutMs/,
    ],
  ])('refuses to start a relay with %s', (_case, change, error) => {
    expect(() =>
      startOutboxRelay({
        pool: undefined as never,
        service: 'sample',
        broker: { url },
        logger,
        ...change,
      }),
    ).toThrow(error);
  });

  it.each([0, -1, 1.5])('refuses to start a consumer with maxAttempts %s', (maxAttempts) => {
    expect(() =>
      startConsumer({
        pool: undefined as never,
        broker: { url },
        logger,
        service: 'sample',
        name: 'check',
        handlers: { 'sample.note.created.v1': eventHandler(z.object({}), () => Promise.resolve()) },
        maxAttempts,
      }),
    ).toThrow(/maxAttempts/);
  });
});
