import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { LOCALES } from '../../../i18n/locales.ts';
import { PREFERENCE_MAX_AGE, preferenceCookieNames } from '../../../lib/preferences.ts';
import { safeReturnTo } from '../../../server/cookies.ts';
import { hasSmallBody, isSameOrigin } from '../../../server/request-checks.ts';
import { webRuntime } from '../../../server/runtime.ts';

// POST /preferences/locale: the language switcher of the header, a plain form (docs/adr/0025). It
// remembers the language for this browser and sends the viewer back to the page they were on.
// Signed in or not: the choice is no personal data and outlives the session.

const FORM_TYPE = /^application\/x-www-form-urlencoded\s*(;|$)/i;

const choice = z.object({
  locale: z.enum(LOCALES),
  // A way back that is too long or not ours still switches the language, and goes home
  // (safeReturnTo); hasSmallBody bounds the body.
  returnTo: z.string().optional(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const { config } = await webRuntime();
  // Another site cannot change the language either: our Origin only, as for logout, and only the
  // switcher's own kind of body.
  if (
    !isSameOrigin(request.headers, config.baseUrl.origin) ||
    !FORM_TYPE.test(request.headers.get('content-type') ?? '') ||
    !hasSmallBody(request.headers)
  ) {
    return new NextResponse(null, { status: 403 });
  }
  const form = await request.formData().catch(() => undefined);
  const parsed = choice.safeParse(form === undefined ? undefined : Object.fromEntries(form));
  if (!parsed.success) return new NextResponse(null, { status: 422 });
  const destination = new URL(safeReturnTo(parsed.data.returnTo), config.baseUrl);
  const response = NextResponse.redirect(destination, 303);
  response.cookies.set(preferenceCookieNames(config.projectName).locale, parsed.data.locale, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: PREFERENCE_MAX_AGE,
  });
  response.headers.set('cache-control', 'no-store');
  return response;
}
