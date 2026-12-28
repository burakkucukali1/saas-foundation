import type { NextResponse } from 'next/server';
import { subscriptionRenewalSchema } from '../../../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../../../server/request-checks.ts';
import {
  failure,
  isOwnJsonRequest,
  noContent,
  problem,
} from '../../../../../../server/route-responses.ts';
import { setCancelAtPeriodEnd, tenantBySlug } from '../../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/billing/subscription: ends the tenant's subscription at the end of the
// period it is paid for, or keeps it renewing (docs/adr/0037). The plan itself changes when the
// billing service reports it to the entitlement service.

interface Context {
  readonly params: Promise<{ tenantSlug: string }>;
}

export async function PUT(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = subscriptionRenewalSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, 'No such tenant');
    await setCancelAtPeriodEnd(tenant, body.data.cancelAtPeriodEnd);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
