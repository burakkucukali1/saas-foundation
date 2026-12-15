import { cookies } from 'next/headers';
import { webRuntime } from './runtime.ts';

// The only part of the backend-for-frontend that pages and layouts may use (.dependency-cruiser.mjs):
// it gives them who is signed in, never a token, so no token can reach a client component.

/** What pages may know about the signed-in user. */
export interface SignedInUser {
  /** Keycloak's user id. */
  readonly subject: string;
  readonly username: string;
}

/** The signed-in user for a server component (refreshing the session when needed), or undefined. */
export async function currentUser(): Promise<SignedInUser | undefined> {
  // cookies() first: it makes the page dynamic, so nothing here runs at build time.
  const jar = await cookies();
  const runtime = await webRuntime();
  const session = await runtime.auth.currentSession(jar.get(runtime.cookies.session)?.value);
  return session === undefined
    ? undefined
    : { subject: session.subject, username: session.username };
}
