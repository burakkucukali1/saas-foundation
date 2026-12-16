// Infrastructure layer: adapters for the application's ports. SQL with parameters only.
// Every query runs in a transaction scoped to the calling user (app.subject): row-level security
// then shows only that user's memberships and tenants, even to a query without a membership join
// (migrations/, docs/adr/0010). The joins stay as a second line of defence. Only active tenants are
// served: one that is still being provisioned, or failed, is not (docs/adr/0015).
import { withSettingsTransaction } from '@workspace/db';
import type pg from 'pg';
import type { TenantDirectory } from '../application/tenants.ts';
import { PLACEMENTS, type Placement, type Tenant } from '../domain/tenant.ts';

/** The setting the subject policies read. */
export const SUBJECT_SETTING = 'app.subject';

interface TenantRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly placement: string;
  readonly created_at: Date;
}

function isPlacement(value: string): value is Placement {
  return (PLACEMENTS as readonly string[]).includes(value);
}

/** Maps a row; a placement the domain does not know is a schema drift and fails loudly. */
function toTenant(row: TenantRow): Tenant {
  if (!isPlacement(row.placement)) throw new Error(`Unknown tenant placement in the database`);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    placement: row.placement,
    createdAt: row.created_at,
  };
}

/** Runs `work` in a transaction that row-level security limits to `subject`'s tenants. */
export function withSubjectTransaction<T>(
  pool: pg.Pool,
  subject: string,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  return withSettingsTransaction(pool, { [SUBJECT_SETTING]: subject }, work);
}

/** Reads tenants through the app role's pool, as the calling user sees them. */
export function postgresTenantDirectory(pool: pg.Pool): TenantDirectory {
  return {
    async findForMember(subject, slug) {
      const { rows } = await withSubjectTransaction(pool, subject, (client) =>
        client.query<TenantRow>(
          `SELECT t.id, t.slug, t.name, t.placement, t.created_at FROM tenants t
             JOIN memberships m ON m.tenant_id = t.id AND m.subject = $1
            WHERE t.slug = $2 AND t.status = 'active'`,
          [subject, slug],
        ),
      );
      const row = rows[0];
      return row === undefined ? undefined : toTenant(row);
    },
    async listForMember(subject, limit) {
      const { rows } = await withSubjectTransaction(pool, subject, (client) =>
        client.query<TenantRow>(
          `SELECT t.id, t.slug, t.name, t.placement, t.created_at FROM tenants t
             JOIN memberships m ON m.tenant_id = t.id AND m.subject = $1
            WHERE t.status = 'active'
            ORDER BY t.slug LIMIT $2`,
          [subject, limit],
        ),
      );
      return rows.map(toTenant);
    },
  };
}
