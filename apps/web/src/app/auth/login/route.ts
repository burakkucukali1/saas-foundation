import { NextResponse, type NextRequest } from 'next/server';
import { chooseLocale, preferenceCookieNames } from '../../../lib/preferences.ts';
import { LOGIN_COOKIE } from '../../../server/cookies.ts';
import { webRuntime } from '../../../server/runtime.ts';

// GET /auth/login?returnTo=/path: sends the browser to Keycloak. The login cookie binds the
// redirect back to this browser; state, nonce and PKCE verifier stay on the server. Keycloak's
// login page gets the app's language, chosen as for every page (docs/adr/0025, 0026).
export async function GET(request: NextRequest): Promise<NextResponse> {
  const { auth, config, cookies } = await webRuntime();
  const locale = chooseLocale(
    request.cookies.get(preferenceCookieNames(config.projectName).locale)?.value,
    request.headers.get('accept-language'),
  );
  const { authorizationUrl, loginId } = await auth.startLogin(
    request.nextUrl.searchParams.get('returnTo'),
    locale,
  );
  const response = NextResponse.redirect(authorizationUrl, 303);
  response.cookies.set(cookies.login, loginId, LOGIN_COOKIE);
  response.headers.set('cache-control', 'no-store');
  return response;
}
