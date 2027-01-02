import { NextResponse } from 'next/server';
import { UNSUBSCRIBE_PATH, unsubscribeTokenSchema } from '../../../lib/unsubscribe.ts';
import { failure, problem } from '../../../server/route-responses.ts';
import { webRuntime } from '../../../server/runtime.ts';
import { unsubscribeWithLink } from '../../../server/unsubscribe.ts';

// /api/unsubscribe?token=...: what a mail client's own "unsubscribe" posts to (RFC 8058), and the button
// of our page. The one route that takes a POST from anywhere: it reads neither a cookie nor the body, and
// the link's token allows nothing but to end one subscription (docs/adr/0069).

function tokenOf(request: Request): string | undefined {
  return unsubscribeTokenSchema.safeParse(new URL(request.url).searchParams.get('token')).data;
}

export async function POST(request: Request): Promise<NextResponse> {
  const token = tokenOf(request);
  if (token === undefined) return problem(422, 'Not accepted');
  try {
    if (!(await unsubscribeWithLink(token))) return problem(422, 'Not accepted');
    // An empty 200, which mail providers ask for; not 204.
    return new NextResponse(null, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return failure(error);
  }
}

/** A mail client without the one-click form opens the address instead: the page asks first. */
export async function GET(request: Request): Promise<NextResponse> {
  const { config } = await webRuntime();
  const page = new URL(UNSUBSCRIBE_PATH, config.baseUrl);
  const token = tokenOf(request);
  if (token !== undefined) page.searchParams.set('token', token);
  const response = NextResponse.redirect(page, 303);
  response.headers.set('cache-control', 'no-store');
  return response;
}
