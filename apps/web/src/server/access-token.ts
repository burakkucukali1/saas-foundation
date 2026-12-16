import 'server-only';
import { cookies } from 'next/headers';
import { webRuntime } from './runtime.ts';

// The signed-in user's access token, for the backend-for-frontend's calls to the services. Pages and
// layouts cannot import this module (.dependency-cruiser.mjs: pages-get-no-tokens), and `server-only`
// makes a client component that imports it fail to build.

export class NotSignedInError extends Error {
  override readonly name = 'NotSignedInError';
  constructor() {
    super('No signed-in user.');
  }
}

/** The current session's access token (refreshed when needed); throws NotSignedInError. */
export async function currentAccessToken(): Promise<string> {
  const jar = await cookies();
  const runtime = await webRuntime();
  const session = await runtime.auth.currentSession(jar.get(runtime.cookies.session)?.value);
  if (session === undefined) throw new NotSignedInError();
  return session.accessToken;
}
