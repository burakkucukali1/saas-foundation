import { NextRequest } from 'next/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { proxy } from '../src/proxy.ts';

// What the proxy tells the page about the request (docs/adr/0064). Its policy is covered in
// csp.test.ts, its redirect to the login in the browser tests.

vi.mock('../src/server/config.ts', () => ({
  readProxyConfig: () => ({
    projectName: 'example',
    baseUrl: new URL('https://app.example.test'),
    issuer: new URL('https://id.example.test/realms/example'),
    errorReportingOrigin: undefined,
  }),
}));

beforeAll(() => {
  vi.stubEnv('NODE_ENV', 'production');
});

describe('the proxy', () => {
  it('names the path of the page, whatever the client says it is', () => {
    const response = proxy(
      new NextRequest('https://app.example.test/invitations/accept?token=fictional', {
        headers: { 'x-pathname': '/t/west' },
      }),
    );
    // Next.js hands the changed request headers on under this prefix.
    expect(response.headers.get('x-middleware-request-x-pathname')).toBe('/invitations/accept');
  });
});
