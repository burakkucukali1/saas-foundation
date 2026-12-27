import { reportError } from '@workspace/telemetry/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestError } from '../src/instrumentation.ts';

// The web server's failed requests go to error reporting (docs/adr/0027) with the error alone: not
// the request's path, headers or cookies. The reporter is tested in @workspace/error-reporting.

vi.mock('@workspace/telemetry/web', () => ({ reportError: vi.fn() }));

const request = {
  path: '/t/north?token=fictional-query-token',
  method: 'GET',
  headers: { cookie: '__Host-example-session=fictional-session-id' },
};
const errorContext = {
  routerKind: 'App Router',
  routePath: '/t/[tenantSlug]',
  routeType: 'render',
  revalidateReason: undefined,
} as const;

describe("the web server's failed requests", () => {
  const runtime = process.env['NEXT_RUNTIME'];
  beforeEach(() => {
    vi.mocked(reportError).mockClear();
  });
  afterEach(() => {
    if (runtime === undefined) delete process.env['NEXT_RUNTIME'];
    else process.env['NEXT_RUNTIME'] = runtime;
  });

  it('are reported with the error only', async () => {
    process.env['NEXT_RUNTIME'] = 'nodejs';
    const error = new Error('fictional render failure');
    await onRequestError(error, request, errorContext);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]).toEqual([error]);
  });

  it('are not reported from the edge runtime, where the Node SDK does not run', async () => {
    process.env['NEXT_RUNTIME'] = 'edge';
    await onRequestError(new Error('fictional'), request, errorContext);
    expect(reportError).not.toHaveBeenCalled();
  });
});
