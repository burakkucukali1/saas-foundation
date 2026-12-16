import type { NextResponse } from 'next/server';
import { newRoleSchema } from '../../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../../server/request-checks.ts';
import { failure, isOwnJsonRequest, json, problem } from '../../../../../server/route-responses.ts';
import { createRole, rolesOf, tenantBySlug } from '../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/roles: the browser's way to a tenant's roles. The tenant comes from the
// tenancy service (membership checked); the access service decides what the user may do in it.

interface Context {
  readonly params: Promise<{ tenantSlug: string }>;
}

const NOT_FOUND = 'No such tenant';

export async function GET(_request: Request, context: Context): Promise<NextResponse> {
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, NOT_FOUND);
    return json(await rolesOf(tenant));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  // Before parsing: a script outside a browser can send any body, even without a session.
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = newRoleSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, NOT_FOUND);
    return json(await createRole(tenant, body.data), 201);
  } catch (error) {
    return failure(error);
  }
}
