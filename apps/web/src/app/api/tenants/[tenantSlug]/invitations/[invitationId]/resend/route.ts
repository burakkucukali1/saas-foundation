import type { NextResponse } from 'next/server';
import { z } from 'zod';
import { invitationResendSchema } from '../../../../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../../../../server/request-checks.ts';
import {
  failure,
  isOwnJsonRequest,
  noContent,
  problem,
} from '../../../../../../../server/route-responses.ts';
import { resendInvitation, tenantBySlug } from '../../../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/invitations/{invitationId}/resend: sends an open invitation again, with a
// new link (docs/adr/0057). The tenancy service decides whether the user may.

interface Context {
  readonly params: Promise<{ tenantSlug: string; invitationId: string }>;
}

export async function POST(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  // Before parsing: a script outside a browser can send any body, even without a session.
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const params = await context.params;
  if (!z.uuid().safeParse(params.invitationId).success) return problem(404, 'No such invitation');
  const body = invitationResendSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    const tenant = await tenantBySlug(params.tenantSlug);
    if (tenant === undefined) return problem(404, 'No such tenant');
    await resendInvitation(tenant, params.invitationId, body.data);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
