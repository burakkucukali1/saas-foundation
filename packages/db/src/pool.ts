import type { Logger } from '@workspace/logger';
import pg from 'pg';

export interface CreatePoolOptions {
  /** Connection string of the service's runtime role (`<service>_app`), never the migrator. */
  readonly connectionString: string;
  /** Shown in pg_stat_activity, for example `tenancy-service`. */
  readonly applicationName: string;
  readonly logger: Logger;
  /** Maximum number of connections; 10 by default. */
  readonly max?: number;
}

/**
 * Connection pool for a service. Errors of idle connections (for example a database restart) are
 * logged instead of crashing the process. Queries use parameters only: pool.query(text, values).
 */
export function createPool(options: CreatePoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    application_name: options.applicationName,
    max: options.max ?? 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
  });
  pool.on('error', (error) => {
    options.logger.error({ err: error }, 'idle database connection failed');
  });
  return pool;
}

/** COMMIT rolled back: a statement of the work failed, and the work went on without rethrowing. */
export class TransactionRolledBackError extends Error {
  constructor() {
    super('The transaction was rolled back at COMMIT: one of its statements had failed.');
    this.name = 'TransactionRolledBackError';
  }
}

/**
 * Runs `work` in one transaction on one connection: COMMIT when it resolves, ROLLBACK when it
 * throws. A COMMIT that PostgreSQL turned into a ROLLBACK (the work caught a failed statement and
 * resolved) throws TransactionRolledBackError. A connection whose ROLLBACK fails is discarded
 * rather than returned to the pool, and the caller gets an AggregateError holding both errors (the
 * work's error is also its cause).
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  // The pool listens for errors only on idle clients. Without this, a connection that dies while
  // checked out (database restart, pg_terminate_backend) emits an unhandled 'error' and crashes the
  // process. The failing query rejects as well, so the error reaches the caller that way.
  const onError = (error: Error): void => {
    broken = error;
  };
  client.on('error', onError);
  try {
    await client.query('BEGIN');
    const result = await work(client);
    // PostgreSQL answers COMMIT of a failed transaction (an error the work caught and ignored) with
    // ROLLBACK and no error: report that as a failure, never as a commit.
    const commit = await client.query('COMMIT');
    if (commit.command !== 'COMMIT') {
      throw new TransactionRolledBackError();
    }
    return result;
  } catch (error) {
    let rollbackFailure: Error | undefined;
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      rollbackFailure =
        rollbackError instanceof Error ? rollbackError : new Error('ROLLBACK failed');
      broken ??= rollbackFailure;
    }
    if (rollbackFailure !== undefined) {
      throw new AggregateError(
        [error, rollbackFailure],
        'transaction failed and its ROLLBACK failed',
        { cause: error },
      );
    }
    throw error;
  } finally {
    client.off('error', onError);
    client.release(broken);
  }
}

/** Readiness check for createHttpApp: the pool can run a query. */
export function databaseReadiness(pool: pg.Pool): () => Promise<void> {
  return async () => {
    await pool.query('SELECT 1');
  };
}
