import type { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  failure,
  isOwnRequest,
  noContent,
  problem,
} from '../../../../../../server/route-responses.ts';
import { deleteRole, tenantBySlug } from '../../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/roles/{roleId}: deletes one of the tenant's roles. The tenant comes from
// the tenancy service (membership checked); the access service decides whether the user may.

interface Context {
  readonly params: Promise<{ tenantSlug: string; roleId: string }>;
}

const roleId = z.uuid();

export async function DELETE(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnRequest(request))) return problem(403, 'Refused');
  const params = await context.params;
  const id = roleId.safeParse(params.roleId);
  if (!id.success) return problem(404, 'No such role');
  try {
    const tenant = await tenantBySlug(params.tenantSlug);
    if (tenant === undefined) return problem(404, 'No such tenant');
    await deleteRole(tenant, id.data);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
