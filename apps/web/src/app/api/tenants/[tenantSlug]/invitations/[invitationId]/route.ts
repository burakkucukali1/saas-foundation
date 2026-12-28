import type { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  failure,
  isOwnRequest,
  noContent,
  problem,
} from '../../../../../../server/route-responses.ts';
import { tenantBySlug, withdrawInvitation } from '../../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/invitations/{invitationId}: withdraws an open invitation, which frees
// its seat (docs/adr/0035). The tenancy service decides whether the user may.

interface Context {
  readonly params: Promise<{ tenantSlug: string; invitationId: string }>;
}

const invitationId = z.uuid();

export async function DELETE(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnRequest(request))) return problem(403, 'Refused');
  const params = await context.params;
  if (!invitationId.safeParse(params.invitationId).success) {
    return problem(404, 'No such invitation');
  }
  try {
    const tenant = await tenantBySlug(params.tenantSlug);
    if (tenant === undefined) return problem(404, 'No such tenant');
    await withdrawInvitation(tenant, params.invitationId);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
