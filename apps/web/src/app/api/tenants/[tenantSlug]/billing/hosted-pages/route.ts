import type { NextResponse } from 'next/server';
import { hostedPageRequestSchema } from '../../../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../../../server/request-checks.ts';
import {
  failure,
  isOwnJsonRequest,
  json,
  problem,
} from '../../../../../../server/route-responses.ts';
import { hostedPageFor, tenantBySlug } from '../../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/billing/hosted-pages: a page of the payment provider for the browser to
// go to, to buy a plan or to manage the subscription (docs/adr/0037). Payment happens there only:
// this app never sees card data. The page to come back to is the tenant's, set on the server.

interface Context {
  readonly params: Promise<{ tenantSlug: string }>;
}

export async function POST(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  // Before parsing: a script outside a browser can send any body, even without a session.
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = hostedPageRequestSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, 'No such tenant');
    return json(await hostedPageFor(tenant, body.data));
  } catch (error) {
    return failure(error);
  }
}
