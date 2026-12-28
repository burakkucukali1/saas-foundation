import type { NextResponse } from 'next/server';
import { failure, json, problem } from '../../../../../server/route-responses.ts';
import { membersOf, tenantBySlug } from '../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/members: the browser's way to a tenant's members (docs/adr/0024). The
// tenant comes from the tenancy service (membership checked); the tenancy and access services decide
// what the user may do in it. Members join by invitation (../invitations, docs/adr/0035).

interface Context {
  readonly params: Promise<{ tenantSlug: string }>;
}

export async function GET(_request: Request, context: Context): Promise<NextResponse> {
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, 'No such tenant');
    const members = await membersOf(tenant);
    return members === 'hidden' ? problem(403, 'Not allowed') : json(members);
  } catch (error) {
    return failure(error);
  }
}
