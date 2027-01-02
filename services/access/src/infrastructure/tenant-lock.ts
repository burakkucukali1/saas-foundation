// One lock per tenant for everything that changes who may do what in it (docs/adr/0067): the API's
// changes and the membership events. Whoever holds it reads grants that nothing else changes before
// its transaction ends. Always taken before any role, assignment or membership is read or locked, so
// the holders cannot block each other.
import type pg from 'pg';

/**
 * Waits for the tenant's lock, 5 seconds at most, and holds it until the transaction ends. Every later
 * wait for a row in the transaction has the same limit.
 */
export async function lockTenant(client: pg.PoolClient, tenantId: string): Promise<void> {
  // Not for long: whoever waits keeps a connection of the pool.
  await client.query("SET LOCAL lock_timeout = '5s'");
  // A holder that hangs is ended well before the consumer gives up on a waiting event (5 attempts).
  await client.query("SET LOCAL idle_in_transaction_session_timeout = '10s'");
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    // The path's tenant id may be in capitals: one tenant, one lock.
    `access-changes:${tenantId.toLowerCase()}`,
  ]);
}
