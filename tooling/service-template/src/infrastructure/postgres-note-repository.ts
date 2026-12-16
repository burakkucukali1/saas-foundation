// Infrastructure layer: adapters for the application's ports. SQL with parameters only.
// Every query runs in a tenant-scoped transaction (docs/adr/0010): row-level security limits it to
// that tenant even if a query forgot its tenant filter. The filters stay as a second line of defence
// and so that the indexes led by tenant_id are used. Each tenant's data is in the database its
// placement names (pool or silo, docs/adr/0015): `pools` picks it.
import { withTenantTransaction } from '@workspace/db';
import { enqueueEvent } from '@workspace/messaging';
import { TenantNotProvisionedError, type TenantPools } from '@workspace/tenancy';
import type pg from 'pg';
import { TenantUnavailableError, type NoteRepository } from '../application/notes.ts';
import type { Note } from '../domain/note.ts';

interface NoteRow {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly created_at: Date;
}

function toNote(row: NoteRow): Note {
  return { id: row.id, title: row.title, body: row.body, createdAt: row.created_at };
}

async function poolOf(pools: TenantPools, tenantId: string): Promise<pg.Pool> {
  try {
    return await pools.forTenant(tenantId);
  } catch (error) {
    if (error instanceof TenantNotProvisionedError) throw new TenantUnavailableError();
    throw error;
  }
}

/** Stores notes in the tenant's database (pool or silo), through the app role. */
export function postgresNoteRepository(pools: TenantPools): NoteRepository {
  return {
    async add(tenantId, note, event) {
      // The outbox row goes to the same database as the note; that database's relay publishes it.
      await withTenantTransaction(await poolOf(pools, tenantId), tenantId, async (client) => {
        await client.query(
          'INSERT INTO notes (tenant_id, id, title, body, created_at) VALUES ($1, $2, $3, $4, $5)',
          [tenantId, note.id, note.title, note.body, note.createdAt],
        );
        // Same transaction: the outbox relay publishes the event once this commits.
        await enqueueEvent(client, { ...event, tenantId });
      });
    },
    async findById(tenantId, id) {
      const pool = await poolOf(pools, tenantId);
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<NoteRow>(
          'SELECT id, title, body, created_at FROM notes WHERE tenant_id = $1 AND id = $2',
          [tenantId, id],
        ),
      );
      const row = rows[0];
      return row === undefined ? undefined : toNote(row);
    },
    async list(tenantId, limit) {
      const pool = await poolOf(pools, tenantId);
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<NoteRow>(
          `SELECT id, title, body, created_at FROM notes WHERE tenant_id = $1
            ORDER BY created_at DESC, id DESC LIMIT $2`,
          [tenantId, limit],
        ),
      );
      return rows.map(toNote);
    },
  };
}
