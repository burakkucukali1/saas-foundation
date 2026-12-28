import type { NextResponse } from 'next/server';
import { newInvitationSchema } from '../../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../../server/request-checks.ts';
import {
  failure,
  isOwnJsonRequest,
  json,
  noContent,
  problem,
} from '../../../../../server/route-responses.ts';
import { invitationsOf, invite, tenantBySlug } from '../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/invitations: a tenant's open invitations, and inviting an address
// (docs/adr/0035). The tenant comes from the tenancy service (membership checked), which decides
// whether the user may, and keeps the plan's member limit.

interface Context {
  readonly params: Promise<{ tenantSlug: string }>;
}

const NOT_FOUND = 'No such tenant';

export async function GET(_request: Request, context: Context): Promise<NextResponse> {
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, NOT_FOUND);
    return json(await invitationsOf(tenant));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  // Before parsing: a script outside a browser can send any body, even without a session.
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = newInvitationSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, NOT_FOUND);
    await invite(tenant, body.data);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
