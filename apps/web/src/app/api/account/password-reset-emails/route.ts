import type { NextResponse } from 'next/server';
import { passwordResetRequestSchema } from '../../../../lib/profile.ts';
import { requestPasswordReset } from '../../../../server/account-data.ts';
import { hasSmallBody } from '../../../../server/request-checks.ts';
import {
  failure,
  isOwnJsonRequest,
  noContent,
  problem,
} from '../../../../server/route-responses.ts';

// POST /api/account/password-reset-emails: the signed-in user has the email with the link to a new
// password sent to their own verified address (docs/adr/0050). The browser sends the language only;
// the notification service limits how often.

export async function POST(request: Request): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  // Before parsing: a script outside a browser can send any body, even without a session.
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = passwordResetRequestSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    await requestPasswordReset(body.data);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
