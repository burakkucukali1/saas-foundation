// Reading assignments, shared by the store (its own transactions) and the membership writer (the
// consumer's transaction). SQL with parameters only, in the tenant's transaction (docs/adr/0010).
import type pg from 'pg';
import type { SubjectGrants } from '../application/grants.ts';
import type { RoleRef, Scope } from '../domain/access.ts';

interface GrantRow {
  readonly subject: string;
  readonly system_role: string | null;
  readonly role_id: string | null;
  readonly permissions: string[] | null;
  readonly scope_type: string | null;
  readonly scope_id: string | null;
}

/** The table's checks allow exactly one kind of role; anything else is schema drift. */
export function toRoleRef(row: {
  readonly system_role: string | null;
  readonly role_id: string | null;
}): RoleRef {
  if (row.system_role !== null) return { kind: 'system', key: row.system_role };
  if (row.role_id !== null) return { kind: 'tenant', roleId: row.role_id };
  throw new Error('An assignment without a role in the database');
}

export function toScope(row: {
  readonly scope_type: string | null;
  readonly scope_id: string | null;
}): Scope {
  return row.scope_type !== null && row.scope_id !== null
    ? { kind: 'resource', type: row.scope_type, id: row.scope_id }
    : { kind: 'tenant' };
}

/** One subject's grants, as selectGrantsOfAll reads them. */
export async function selectGrants(
  client: pg.PoolClient,
  tenantId: string,
  subject: string,
): Promise<SubjectGrants> {
  const grants = await selectGrantsOfAll(client, tenantId, [subject]);
  return grants.get(subject) ?? { member: false, assignments: [] };
}

/**
 * Every assignment of each subject in the tenant, with its tenant role's permissions, and whether it
 * is a member; a subject the tenant does not know is none and has none. A newer `version` than the
 * membership's, without a reserved removal, was written by a service of before docs/adr/0057, maybe
 * for a removal: then it is no member until tenancy says so.
 */
export async function selectGrantsOfAll(
  client: pg.PoolClient,
  tenantId: string,
  subjects: readonly string[],
): Promise<ReadonlyMap<string, SubjectGrants>> {
  const members = await client.query<{ subject: string }>(
    `SELECT subject FROM membership_versions
      WHERE tenant_id = $1 AND subject = ANY($2::text[]) AND member
        AND (version <= member_version OR removing)`,
    [tenantId, subjects],
  );
  const { rows } = await client.query<GrantRow>(
    `SELECT a.subject, a.system_role, a.role_id, r.permissions, a.scope_type, a.scope_id
       FROM assignments a
       LEFT JOIN roles r ON r.tenant_id = a.tenant_id AND r.id = a.role_id
      WHERE a.tenant_id = $1 AND a.subject = ANY($2::text[])`,
    [tenantId, subjects],
  );
  const memberSubjects = new Set(members.rows.map((row) => row.subject));
  return new Map(
    subjects.map((subject) => [
      subject,
      {
        member: memberSubjects.has(subject),
        assignments: rows
          .filter((row) => row.subject === subject)
          .map((row) => ({
            role: toRoleRef(row),
            permissions: row.permissions ?? undefined,
            scope: toScope(row),
          })),
      },
    ]),
  );
}
