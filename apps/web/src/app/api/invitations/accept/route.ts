import type { NextResponse } from 'next/server';
import { acceptInvitationSchema } from '../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../server/request-checks.ts';
import { failure, isOwnJsonRequest, json, problem } from '../../../../server/route-responses.ts';
import { acceptInvitation } from '../../../../server/tenant-data.ts';

// /api/invitations/accept: the signed-in user accepts an invitation with its link's token
// (docs/adr/0035). The tenancy service checks the token and that the user's verified address is
// the invited one; the answer is the tenant, for the browser to open.

export async function POST(request: Request): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = acceptInvitationSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    return json(await acceptInvitation(body.data.token));
  } catch (error) {
    return failure(error);
  }
}
