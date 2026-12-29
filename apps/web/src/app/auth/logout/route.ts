import { NextResponse, type NextRequest } from 'next/server';
import { EXPIRED_COOKIE } from '../../../server/cookies.ts';
import { webRuntime } from '../../../server/runtime.ts';

// POST /auth/logout (a form on our own pages): ends the session at once, revokes the refresh token
// and sends the browser to Keycloak's logout, which returns it to the public landing page (docs/adr/0042).
export async function POST(request: NextRequest): Promise<NextResponse> {
  const { auth, config, cookies } = await webRuntime();
  // Cross-site requests are refused: SameSite=Lax already withholds the cookie, this is the second line.
  if (request.headers.get('origin') !== config.baseUrl.origin) {
    return new NextResponse(null, { status: 403 });
  }
  const destination = await auth.logout(request.cookies.get(cookies.session)?.value);
  const response = NextResponse.redirect(destination, 303);
  response.cookies.set(cookies.session, '', EXPIRED_COOKIE);
  response.headers.set('cache-control', 'no-store');
  return response;
}
