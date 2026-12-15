import type { ReactNode } from 'react';
import { currentUser } from '../server/session.ts';

export default async function HomePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<ReactNode> {
  const user = await currentUser();
  const { login } = await searchParams;
  return (
    <main>
      <h1>SaaS Foundation</h1>
      {login === 'failed' && <p role="alert">Sign-in failed. Please try again.</p>}
      {user === undefined ? (
        <a href="/auth/login?returnTo=/account">Sign in</a>
      ) : (
        <p>
          Signed in as <strong>{user.username}</strong>. <a href="/account">Your account</a>
        </p>
      )}
    </main>
  );
}
