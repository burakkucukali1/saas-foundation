import { NextResponse, type NextRequest } from 'next/server';
import { LoginError } from '../../../server/auth-service.ts';
import { EXPIRED_COOKIE, SESSION_COOKIE } from '../../../server/cookies.ts';
import { webRuntime } from '../../../server/runtime.ts';

// GET /auth/callback: Keycloak's redirect back after login. Creates the session and sets its cookie.
export async function GET(request: NextRequest): Promise<NextResponse> {
  const { auth, config, cookies, logger } = await webRuntime();
  // The registered redirect URI, not the Host header, is the base of the URL that is checked.
  const callbackUrl = new URL(
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
    config.baseUrl,
  );
  try {
    const { sessionId, returnTo } = await auth.finishLogin(
      callbackUrl,
      request.cookies.get(cookies.login)?.value,
      request.cookies.get(cookies.session)?.value,
    );
    const response = NextResponse.redirect(new URL(returnTo, config.baseUrl), 303);
    response.cookies.set(cookies.session, sessionId, SESSION_COOKIE);
    response.cookies.set(cookies.login, '', EXPIRED_COOKIE);
    response.headers.set('cache-control', 'no-store');
    return response;
  } catch (error) {
    if (!(error instanceof LoginError)) throw error;
    logger.warn({ reason: error.reason }, 'login failed');
    const response = NextResponse.redirect(new URL('/?login=failed', config.baseUrl), 303);
    response.cookies.set(cookies.login, '', EXPIRED_COOKIE);
    response.headers.set('cache-control', 'no-store');
    return response;
  }
}
