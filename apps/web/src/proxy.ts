import { NextResponse, type NextRequest } from 'next/server';
import { readProxyConfig, type ProxyConfig } from './server/config.ts';
import { cookieNames } from './server/cookies.ts';

// Next.js proxy (formerly middleware): an early, optimistic check only. Browsers without a session
// cookie go to login before the page renders; the page itself checks the session in Redis.

let settings: ProxyConfig | undefined;

export function proxy(request: NextRequest): NextResponse {
  settings ??= readProxyConfig(process.env);
  if (request.cookies.has(cookieNames(settings.projectName).session)) return NextResponse.next();
  // The configured origin, never the Host header, is the base of the redirect.
  const login = new URL('/auth/login', settings.baseUrl);
  login.searchParams.set('returnTo', request.nextUrl.pathname);
  const response = NextResponse.redirect(login, 303);
  response.headers.set('cache-control', 'no-store');
  return response;
}

export const config = { matcher: ['/account/:path*'] };
