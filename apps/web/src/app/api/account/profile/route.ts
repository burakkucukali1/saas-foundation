import type { NextResponse } from 'next/server';
import { profileUpdateSchema } from '../../../../lib/profile.ts';
import { updateProfile } from '../../../../server/account-data.ts';
import { hasSmallBody } from '../../../../server/request-checks.ts';
import { failure, isOwnJsonRequest, json, problem } from '../../../../server/route-responses.ts';

// PUT /api/account/profile: the signed-in user changes their full name (docs/adr/0050). Whose name it
// is comes from the session's token, never from the browser.

export async function PUT(request: Request): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  // Before parsing: a script outside a browser can send any body, even without a session.
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = profileUpdateSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    return json(await updateProfile(body.data));
  } catch (error) {
    return failure(error);
  }
}
