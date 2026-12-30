import type { NextResponse } from 'next/server';
import { disableTwoFactor } from '../../../../server/account-data.ts';
import { failure, isOwnRequest, noContent, problem } from '../../../../server/route-responses.ts';

// DELETE /api/account/two-factor: the signed-in user turns two-factor authentication off
// (docs/adr/0053). Only for a recent sign-in; otherwise 403 with the code `sign-in-again`.

export async function DELETE(request: Request): Promise<NextResponse> {
  if (!(await isOwnRequest(request))) return problem(403, 'Refused');
  try {
    await disableTwoFactor();
    return noContent();
  } catch (error) {
    return failure(error);
  }
}
