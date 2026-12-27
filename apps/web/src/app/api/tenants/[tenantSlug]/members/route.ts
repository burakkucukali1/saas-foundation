import type { NextResponse } from 'next/server';
import { newMemberSchema } from '../../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../../server/request-checks.ts';
import {
  failure,
  isOwnJsonRequest,
  json,
  noContent,
  problem,
} from '../../../../../server/route-responses.ts';
import { addMember, membersOf, tenantBySlug } from '../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/members: the browser's way to a tenant's members (docs/adr/0024). The
// tenant comes from the tenancy service (membership checked); the tenancy and access services decide
// what the user may do in it.

interface Context {
  readonly params: Promise<{ tenantSlug: string }>;
}

const NOT_FOUND = 'No such tenant';

export async function GET(_request: Request, context: Context): Promise<NextResponse> {
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, NOT_FOUND);
    const members = await membersOf(tenant);
    return members === 'hidden' ? problem(403, 'Not allowed') : json(members);
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  // Before parsing: a script outside a browser can send any body, even without a session.
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = newMemberSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, NOT_FOUND);
    await addMember(tenant, body.data);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
