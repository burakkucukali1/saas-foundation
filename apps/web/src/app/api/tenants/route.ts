import type { NextResponse } from 'next/server';
import { newTenantSchema } from '../../../lib/tenant-schemas.ts';
import { hasSmallBody } from '../../../server/request-checks.ts';
import { failure, isOwnJsonRequest, json, problem } from '../../../server/route-responses.ts';
import { createTenant } from '../../../server/tenant-data.ts';

// /api/tenants: the signed-in user makes a tenant for themselves and becomes its owner
// (docs/adr/0039). The tenancy service decides whether they may (a verified address, no tenant
// yet); the answer is the tenant, for the browser to open.

export async function POST(request: Request): Promise<NextResponse> {
  if (!(await isOwnJsonRequest(request))) return problem(403, 'Refused');
  if (!hasSmallBody(request.headers)) return problem(413, 'Too large');
  const body = newTenantSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return problem(422, 'Not accepted');
  try {
    return json(await createTenant(body.data), 201);
  } catch (error) {
    return failure(error);
  }
}
