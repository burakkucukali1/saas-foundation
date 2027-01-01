import { NextResponse, type NextRequest } from 'next/server';
import { PATHNAME_HEADER, PROTECTED_PATHS } from './lib/navigation.ts';
import { readProxyConfig, type ProxyConfig } from './server/config.ts';
import { cookieNames } from './server/cookies.ts';
import { contentSecurityPolicy, newNonce } from './server/csp.ts';

// Next.js proxy (formerly middleware), on every page and route:
//   - it sets the Content-Security-Policy with a nonce of this request (server/csp.ts);
//   - it sends browsers without a session cookie to login before a protected page renders. This is
//     an early, optimistic check only: the page itself checks the session in Redis;
//   - it names the page's path in a request header, which a layout cannot learn otherwise
//     (docs/adr/0064).

let settings: ProxyConfig | undefined;

export function proxy(request: NextRequest): NextResponse {
  settings ??= readProxyConfig(process.env);
  const { pathname } = request.nextUrl;
  if (
    PROTECTED_PATHS.test(pathname) &&
    !request.cookies.has(cookieNames(settings.projectName).session)
  ) {
    // The configured origin, never the Host header, is the base of the redirect.
    const login = new URL('/auth/login', settings.baseUrl);
    login.searchParams.set('returnTo', pathname);
    const response = NextResponse.redirect(login, 303);
    response.headers.set('cache-control', 'no-store');
    return response;
  }
  const nonce = newNonce();
  const policy = contentSecurityPolicy({
    nonce,
    identityProvider: settings.issuer,
    errorReporting: settings.errorReportingOrigin,
    development: process.env.NODE_ENV === 'development',
  });
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', policy);
  headers.set(PATHNAME_HEADER, pathname);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = {
  // Not for static files, and not for prefetches (they render nothing the policy applies to).
  matcher: [
    {
      source: '/((?!_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
