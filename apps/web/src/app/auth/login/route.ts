import { NextResponse, type NextRequest } from 'next/server';
import { LOGIN_COOKIE } from '../../../server/cookies.ts';
import { webRuntime } from '../../../server/runtime.ts';

// GET /auth/login?returnTo=/path: sends the browser to Keycloak. The login cookie binds the
// redirect back to this browser; state, nonce and PKCE verifier stay on the server.
export async function GET(request: NextRequest): Promise<NextResponse> {
  const { auth, cookies } = await webRuntime();
  const { authorizationUrl, loginId } = await auth.startLogin(
    request.nextUrl.searchParams.get('returnTo'),
  );
  const response = NextResponse.redirect(authorizationUrl, 303);
  response.cookies.set(cookies.login, loginId, LOGIN_COOKIE);
  response.headers.set('cache-control', 'no-store');
  return response;
}
