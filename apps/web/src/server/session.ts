import { cookies } from 'next/headers';
import { cache } from 'react';
import { isSidebarCollapsed, preferenceCookieNames } from '../lib/preferences.ts';
import { webRuntime } from './runtime.ts';

// One of the three parts of the backend-for-frontend that pages and layouts may use
// (.dependency-cruiser.mjs, with tenant-data.ts and account-data.ts): it gives them who is signed in and the viewer's
// preferences, never a token, so no token can reach a client component.

/** What pages may know about the signed-in user. */
export interface SignedInUser {
  /** Keycloak's user id. */
  readonly subject: string;
  readonly username: string;
}

/**
 * The signed-in user for a server component (refreshing the session when needed), or undefined.
 * Once per request: a layout and its page both ask, and must not refresh the session twice.
 */
export const currentUser = cache(async (): Promise<SignedInUser | undefined> => {
  // cookies() first: it makes the page dynamic, so nothing here runs at build time.
  const jar = await cookies();
  const runtime = await webRuntime();
  const session = await runtime.auth.currentSession(jar.get(runtime.cookies.session)?.value);
  return session === undefined
    ? undefined
    : { subject: session.subject, username: session.username };
});

/** The viewer's sidebar choice of this browser (docs/adr/0025): no user data, so pages may have it. */
export interface SidebarPreference {
  /** The cookie the browser writes when the viewer toggles the sidebar. */
  readonly cookieName: string;
  readonly collapsed: boolean;
}

export async function sidebarPreference(): Promise<SidebarPreference> {
  const jar = await cookies();
  const { config } = await webRuntime();
  const cookieName = preferenceCookieNames(config.projectName).sidebar;
  return { cookieName, collapsed: isSidebarCollapsed(jar.get(cookieName)?.value) };
}
