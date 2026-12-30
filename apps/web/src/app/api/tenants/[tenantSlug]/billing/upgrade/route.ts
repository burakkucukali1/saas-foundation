import type { NextResponse } from 'next/server';
import { billingView } from '../../../../../../lib/billing.ts';
import type { Upgrade } from '../../../../../../lib/tenant-schemas.ts';
import { failure, json, problem } from '../../../../../../server/route-responses.ts';
import { billingOf, tenantBySlug } from '../../../../../../server/tenant-data.ts';

// GET /api/tenants/{tenantSlug}/billing/upgrade: whether the sidebar offers an upgrade (docs/adr/0051).
// Only that: a viewer who may not see the subscription gets "no", as if there were nothing to buy.

interface Context {
  readonly params: Promise<{ tenantSlug: string }>;
}

export async function GET(_request: Request, context: Context): Promise<NextResponse> {
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, 'No such tenant');
    const billing = await billingOf(tenant);
    const available = billing !== 'hidden' && billingView(billing).buyable.length > 0;
    return json({ available } satisfies Upgrade);
  } catch (error) {
    return failure(error);
  }
}
