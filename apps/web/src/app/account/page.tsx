import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { currentUser } from '../../server/session.ts';

// A protected page: the proxy redirects browsers without a session cookie; this check is the real one.
export default async function AccountPage(): Promise<ReactNode> {
  const user = await currentUser();
  if (user === undefined) redirect('/auth/login?returnTo=/account');
  return (
    <main>
      <h1>Your account</h1>
      <p>
        Signed in as <strong data-testid="username">{user.username}</strong>.
      </p>
      <form method="post" action="/auth/logout">
        <button type="submit">Sign out</button>
      </form>
    </main>
  );
}
