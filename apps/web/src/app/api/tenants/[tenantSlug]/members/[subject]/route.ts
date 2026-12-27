import type { NextResponse } from 'next/server';
import { memberRoleSchema, SUBJECT } from '../../../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../../../server/request-checks.ts';
import {
  failure,
  isOwnJsonRequest,
  isOwnRequest,
  noContent,
  problem,
} from '../../../../../../server/route-responses.ts';
import {
  changeMemberRole,
  removeMember,
  tenantBySlug,
} from '../../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/members/{subject}: changes a member's role, or removes the member
// (docs/adr/0024). The tenant comes from the tenancy service (membership checked); the tenancy and
// access services decide whether the user may, and keep their rules (no escalation, the last owner).

interface Context {
  readonly params: Promise<{ tenantSlug: string; subject: string }>;
}

const NO_MEMBER = 'No such member';
const NO_TENANT = 'No such tenant';

export async function PUT(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = memberRoleSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  const params = await context.params;
  if (!SUBJECT.test(params.subject)) return problem(404, NO_MEMBER);
  try {
    const tenant = await tenantBySlug(params.tenantSlug);
    if (tenant === undefined) return problem(404, NO_TENANT);
    await changeMemberRole(tenant, params.subject, body.data.role);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnRequest(request))) return problem(403, 'Refused');
  const params = await context.params;
  if (!SUBJECT.test(params.subject)) return problem(404, NO_MEMBER);
  try {
    const tenant = await tenantBySlug(params.tenantSlug);
    if (tenant === undefined) return problem(404, NO_TENANT);
    await removeMember(tenant, params.subject);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
