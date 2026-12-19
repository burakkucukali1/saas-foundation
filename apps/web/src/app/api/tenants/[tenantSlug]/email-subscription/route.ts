import type { NextResponse } from 'next/server';
import { emailSubscriptionRequestSchema } from '../../../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../../../server/request-checks.ts';
import {
  failure,
  isOwnJsonRequest,
  isOwnRequest,
  json,
  noContent,
  problem,
} from '../../../../../server/route-responses.ts';
import {
  subscribeByEmail,
  tenantBySlug,
  unsubscribeByEmail,
} from '../../../../../server/tenant-data.ts';

// /api/tenants/{tenantSlug}/email-subscription: the browser's way to get a tenant's notifications by
// email, or to stop them. The browser sends the language only: the notification service takes the
// address from the user's verified token, and the tenant's name comes from the tenancy service.

interface Context {
  readonly params: Promise<{ tenantSlug: string }>;
}

const NOT_FOUND = 'No such tenant';

export async function PUT(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  // Before parsing: a script outside a browser can send any body, even without a session.
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = emailSubscriptionRequestSchema.safeParse(
    await request.json().catch(() => undefined),
  );
  if (!body.success) return problem(422, 'Not accepted');
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, NOT_FOUND);
    return json(await subscribeByEmail(tenant, body.data));
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: Request, context: Context): Promise<NextResponse> {
  if (!(await isOwnRequest(request))) return problem(403, 'Refused');
  try {
    const tenant = await tenantBySlug((await context.params).tenantSlug);
    if (tenant === undefined) return problem(404, NOT_FOUND);
    await unsubscribeByEmail(tenant);
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
