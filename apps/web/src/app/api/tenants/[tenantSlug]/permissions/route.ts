import type { NextResponse } from 'next/server';
import { failure, json, problem } from '../../../../../server/route-responses.ts';
import { permissionsOf, tenantBySlug } from '../../../../../server/tenant-data.ts';

// GET /api/tenants/{tenantSlug}/permissions: what the signed-in user may do in the tenant, for the
// sidebar's links (docs/adr/0062). Their own permissions only, and only as a member. It decides
// nothing: each service checks every request itself.

interface Context {
  readonly params: Promise<{ tenantSlug: string }>;
}

export async function GET(_request: Request, context: Context): Promise<NextResponse> {
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, 'No such tenant');
    return json({ permissions: [...(await permissionsOf(tenant))] });
  } catch (error) {
    return failure(error);
  }
}
