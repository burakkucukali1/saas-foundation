import { AsyncLocalStorage } from 'node:async_hooks';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  context,
  ROOT_CONTEXT,
  trace,
  type Context,
  type ContextManager,
} from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { createLogger } from '@workspace/logger';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createHttpApp, registerOperations, TENANT_SPAN_ATTRIBUTE } from '../src/index.ts';

// The SDK is registered globally here, as @workspace/telemetry does in a service; its own file keeps
// the registration out of the other tests. The services' context manager comes with the SDK; this
// one carries the active span across the request's awaits the same way.

class AsyncContextManager implements ContextManager {
  private readonly storage = new AsyncLocalStorage<Context>();
  active(): Context {
    return this.storage.getStore() ?? ROOT_CONTEXT;
  }
  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    active: Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this.storage.run(active, () => fn.call(thisArg, ...args));
  }
  bind<T>(_context: Context, target: T): T {
    return target;
  }
  enable(): this {
    return this;
  }
  disable(): this {
    return this;
  }
}

const TENANT = '5e7a9c1b-3d5f-4b7d-9f1a-3c5e7a9c1b30';
const exporter = new InMemorySpanExporter();
let server: Server;
let url: string;

beforeAll(async () => {
  context.setGlobalContextManager(new AsyncContextManager());
  trace.setGlobalTracerProvider(
    new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
  );
  const tracer = trace.getTracer('tenant-span-test');
  const app = createHttpApp({
    logger: createLogger({ name: 'tenant-span-test', level: 'silent' }),
    routes: (router) => {
      // Stands in for the HTTP server span of the instrumentation.
      router.use((_request, response, next) => {
        const span = tracer.startSpan('GET request');
        response.on('finish', () => {
          span.end();
        });
        context.with(trace.setSpan(context.active(), span), next);
      });
      registerOperations(
        router,
        [
          {
            operationId: 'tenantNotes',
            method: 'get',
            path: '/v1/tenants/:tenantId/notes',
            summary: 'Notes of a tenant',
            params: z.strictObject({ tenantId: z.uuid() }),
            responses: { 204: { description: 'No notes' } },
          },
        ],
        {
          tenantNotes: (_input, _request, response) => {
            response.status(204).end();
          },
        },
      );
    },
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  trace.disable();
  context.disable();
});

it('puts the tenant of the path on the active span, so traces can be found by tenant', async () => {
  expect((await fetch(`${url}/v1/tenants/${TENANT}/notes`)).status).toBe(204);
  const span = await vi.waitFor(() => {
    const [finished] = exporter.getFinishedSpans();
    if (finished === undefined) throw new Error('no span yet');
    return finished;
  });
  expect(span.attributes[TENANT_SPAN_ATTRIBUTE]).toBe(TENANT);
});

it('puts no tenant on the span when the tenant in the path is not valid', async () => {
  exporter.reset();
  expect((await fetch(`${url}/v1/tenants/not-a-uuid/notes`)).status).toBe(400);
  const span = await vi.waitFor(() => {
    const [finished] = exporter.getFinishedSpans();
    if (finished === undefined) throw new Error('no span yet');
    return finished;
  });
  expect(span.attributes[TENANT_SPAN_ATTRIBUTE]).toBeUndefined();
});
