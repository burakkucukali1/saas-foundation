import { NextResponse, type NextRequest } from 'next/server';
import { emailLocaleOf } from '../../../lib/notification.ts';
import { chooseLocale, preferenceCookieNames } from '../../../lib/preferences.ts';
import { twoFactorActionSchema } from '../../../lib/two-factor.ts';
import { saveEmailLanguage } from '../../../server/account-data.ts';
import { LOGIN_COOKIE } from '../../../server/cookies.ts';
import { webRuntime } from '../../../server/runtime.ts';

// GET /auth/two-factor?action=setup&returnTo=/path: sends the user to Keycloak's page for the action
// (docs/adr/0053). It is a login like /auth/login with a purpose, so the way back is the same: state,
// PKCE and a new session. Keycloak asks for the password again when the last sign-in is not recent.
export async function GET(request: NextRequest): Promise<NextResponse> {
  const { auth, config, cookies } = await webRuntime();
  const action = twoFactorActionSchema.safeParse(request.nextUrl.searchParams.get('action'));
  if (!action.success) return NextResponse.redirect(new URL('/', config.baseUrl), 303);
  const locale = chooseLocale(
    request.cookies.get(preferenceCookieNames(config.projectName).locale)?.value,
    request.headers.get('accept-language'),
  );
  // The email about the change is written in this language.
  if (request.cookies.has(cookies.session)) await saveEmailLanguage(emailLocaleOf(locale));
  const { authorizationUrl, loginId } = await auth.startLogin(
    request.nextUrl.searchParams.get('returnTo'),
    locale,
    action.data,
  );
  const response = NextResponse.redirect(authorizationUrl, 303);
  response.cookies.set(cookies.login, loginId, LOGIN_COOKIE);
  response.headers.set('cache-control', 'no-store');
  return response;
}
