// A tenant's memberships for the member API (docs/adr/0024). Every query runs in the tenant's
// transaction (row-level security, docs/adr/0010), and each change writes its membership event to
// the outbox in the same transaction (docs/adr/0012). Members join through an invitation
// (postgres-invitation-store.ts, docs/adr/0035). SQL with parameters only.
import { withTenantTransaction } from '@workspace/db';
import type pg from 'pg';
import type { Member, MemberStore } from '../application/members.ts';
import { enqueueMemberRemoved, nextMembershipVersion } from './membership-events.ts';

interface MemberRow {
  readonly subject: string;
  readonly created_at: Date;
}

export function postgresMemberStore(pool: pg.Pool): MemberStore {
  return {
    async list(tenantId) {
      const { rows } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query<MemberRow>(
          `SELECT subject, created_at FROM memberships
            WHERE tenant_id = $1 ORDER BY created_at, subject`,
          [tenantId],
        ),
      );
      return rows.map((row): Member => ({ subject: row.subject, since: row.created_at }));
    },

    async has(tenantId, subject) {
      const { rowCount } = await withTenantTransaction(pool, tenantId, (client) =>
        client.query('SELECT 1 FROM memberships WHERE tenant_id = $1 AND subject = $2', [
          tenantId,
          subject,
        ]),
      );
      return rowCount === 1;
    },

    async nextVersion(tenantId) {
      return withTenantTransaction(pool, tenantId, (client) => nextMembershipVersion(client));
    },

    async remove(tenantId, subject, removedBy, version, correlationId, at) {
      return withTenantTransaction(pool, tenantId, async (client) => {
        // Only a membership made before the removal was reserved: one added again meanwhile
        // stays (docs/adr/0031).
        const { rowCount } = await client.query(
          'DELETE FROM memberships WHERE tenant_id = $1 AND subject = $2 AND version < $3',
          [tenantId, subject, version],
        );
        if (rowCount !== 1) return false;
        await enqueueMemberRemoved(
          client,
          { tenantId, subject, correlationId, at },
          { version, removedBy },
        );
        return true;
      });
    },
  };
}
