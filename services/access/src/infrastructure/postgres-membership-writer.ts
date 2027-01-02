// Adapter of the MembershipWriter port: the writes of one event, in the consumer's tenant
// transaction (the inbox row is part of it), so an event is applied exactly once.
import { enqueueEvent } from '@workspace/messaging';
import type pg from 'pg';
import type { MembershipWriter } from '../application/memberships.ts';
import { selectGrants } from './grants.ts';
import { lockTenant } from './tenant-lock.ts';

export function postgresMembershipWriter(
  client: pg.PoolClient,
  tenantId: string,
): MembershipWriter {
  return {
    lockTenant: () => lockTenant(client, tenantId),

    async recordMembership(subject, version, member) {
      // A member as of a later version than a reserved removal's: that removal did not happen and can
      // no longer happen, as tenancy removes only what is older than the reservation.
      const { rowCount } = await client.query(
        `INSERT INTO membership_versions (tenant_id, subject, version, member, member_version)
         VALUES ($1, $2, 0, $3, $4)
         ON CONFLICT (tenant_id, subject)
         DO UPDATE SET member = EXCLUDED.member, member_version = EXCLUDED.member_version,
           removing = membership_versions.removing
             AND NOT (EXCLUDED.member AND EXCLUDED.member_version > membership_versions.version)
         WHERE membership_versions.member_version < EXCLUDED.member_version`,
        [tenantId, subject, member, version],
      );
      return rowCount === 1;
    },

    async advanceMembership(subject, version, change) {
      // The row lock serializes concurrent events of one subject; the WHERE keeps the highest version.
      // A removal also applies at the version its reservation recorded (docs/adr/0031).
      const sameRemoval =
        change === 'removed'
          ? ' OR (membership_versions.version = EXCLUDED.version AND membership_versions.removing)'
          : '';
      const { rowCount } = await client.query(
        `INSERT INTO membership_versions (tenant_id, subject, version) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, subject) DO UPDATE SET version = EXCLUDED.version, removing = false
         WHERE membership_versions.version < EXCLUDED.version${sameRemoval}`,
        [tenantId, subject, version],
      );
      return rowCount === 1;
    },

    grantsOf(subject) {
      return selectGrants(client, tenantId, subject);
    },

    async rolePermissions(roleId) {
      // Locked: a role deleted or changed at the same moment waits, or is seen as it is after.
      const { rows } = await client.query<{ permissions: string[] }>(
        'SELECT permissions FROM roles WHERE tenant_id = $1 AND id = $2 FOR SHARE',
        [tenantId, roleId],
      );
      return rows[0]?.permissions;
    },

    async addAssignmentIfMissing(assignment) {
      const { role, scope } = assignment;
      // The unique constraint treats NULLs as equal (migration), so a second identical assignment
      // conflicts and is skipped.
      const { rowCount } = await client.query(
        `INSERT INTO assignments
           (tenant_id, id, subject, system_role, role_id, scope_type, scope_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT ON CONSTRAINT assignments_unique DO NOTHING`,
        [
          tenantId,
          assignment.id,
          assignment.subject,
          role.kind === 'system' ? role.key : null,
          role.kind === 'tenant' ? role.roleId : null,
          scope.kind === 'resource' ? scope.type : null,
          scope.kind === 'resource' ? scope.id : null,
          assignment.createdAt,
        ],
      );
      return rowCount === 1;
    },

    async removeSubject(subject) {
      const { rowCount } = await client.query(
        'DELETE FROM assignments WHERE tenant_id = $1 AND subject = $2',
        [tenantId, subject],
      );
      return rowCount ?? 0;
    },

    async publish(event) {
      await enqueueEvent(client, { ...event, tenantId });
    },
  };
}
