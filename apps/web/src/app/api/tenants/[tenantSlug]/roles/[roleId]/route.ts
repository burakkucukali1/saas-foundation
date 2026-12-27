import type { NextResponse } from 'next/server';
import { z } from 'zod';
import { newRoleSchema } from '../../../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../../../server/request-checks.ts';
import {
  failure,
  isOwnJsonRequest,
  isOwnRequest,
  json,
  noContent,
  problem,
} from '../../../../../../server/route-responses.ts';
import { deleteRole, tenantBySlug, updateRole } from '../../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/roles/{roleId}: edits or deletes one of the tenant's roles. The tenant
// comes from the tenancy service (membership checked); the access service decides whether the
// user may.

interface Context {
  readonly params: Promise<{ tenantSlug: string; roleId: string }>;
}

const roleId = z.uuid();
const NO_ROLE = 'No such role';
const NO_TENANT = 'No such tenant';

export async function PUT(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  // Before parsing: a script outside a browser can send any body, even without a session.
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = newRoleSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  const params = await context.params;
  const id = roleId.safeParse(params.roleId);
  if (!id.success) return problem(404, NO_ROLE);
  try {
    const tenant = await tenantBySlug(params.tenantSlug);
    if (tenant === undefined) return problem(404, NO_TENANT);
    return json(await updateRole(tenant, id.data, body.data));
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnRequest(request))) return problem(403, 'Refused');
  const params = await context.params;
  const id = roleId.safeParse(params.roleId);
  if (!id.success) return problem(404, NO_ROLE);
  try {
    const tenant = await tenantBySlug(params.tenantSlug);
    if (tenant === undefined) return problem(404, NO_TENANT);
    await deleteRole(tenant, id.data);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
