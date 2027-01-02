// Waits for another session's lock wait, so that a test about two overlapping transactions does not
// guess with a fixed pause: too short it fails under load, and it passes when nothing waited at all.

/** What these waits need of a pg pool or client; this package does not depend on pg. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

async function pids(on: Queryable, text: string, values: unknown[] = []): Promise<number[]> {
  const { rows } = await on.query(text, values);
  return rows.flatMap((row) =>
    typeof row === 'object' && row !== null && 'pid' in row && typeof row.pid === 'number'
      ? [row.pid]
      : [],
  );
}

/** The process id of the session behind a client. */
export async function backendPid(client: Queryable): Promise<number> {
  const [pid] = await pids(client, 'SELECT pg_backend_pid() AS pid');
  if (pid === undefined) throw new Error('PostgreSQL gave no process id.');
  return pid;
}

/**
 * Waits until a session waits for a lock that the session `holder` holds, and returns the waiting
 * session's process id. `pending` is the work that should wait: when it finishes first it did not
 * wait, which fails the test, and when it fails first its own error is thrown. `observer` looks from
 * outside; any role can see who blocks whom.
 */
export async function untilBlockedBy(
  observer: Queryable,
  holder: number,
  pending: Promise<unknown>,
  timeoutMs = 10_000,
): Promise<number> {
  const over: { error?: Error } = {};
  pending.then(
    () => {
      over.error = new Error('The work finished without waiting for the lock.');
    },
    (error: unknown) => {
      over.error = error instanceof Error ? error : new Error(String(error));
    },
  );
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [waiting] = await pids(
      observer,
      'SELECT pid FROM pg_stat_activity WHERE $1::int = ANY (pg_blocking_pids(pid))',
      [holder],
    );
    if (over.error !== undefined) throw over.error;
    if (waiting !== undefined) return waiting;
    if (Date.now() > deadline) throw new Error('Nothing ever waited for the lock.');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
