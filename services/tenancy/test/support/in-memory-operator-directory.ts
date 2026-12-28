import type { Member } from '../../src/application/members.ts';
import type {
  OperatorAction,
  OperatorDirectory,
  OperatorTenant,
} from '../../src/application/operator.ts';

/** A record the directory wrote: the action, for one tenant. */
export interface RecordedAction extends OperatorAction {
  readonly tenantId: string;
}

/**
 * Second implementation of the OperatorDirectory port, for tests without a database. `recorded`
 * holds what the PostgreSQL adapter writes to the outbox; `failRecording` makes the next record
 * fail, as a database outage would.
 */
export function inMemoryOperatorDirectory(
  tenants: readonly OperatorTenant[],
  members: readonly { readonly tenantId: string; readonly subject: string; readonly since: Date }[],
): OperatorDirectory & { readonly recorded: RecordedAction[]; failRecording: boolean } {
  const recorded: RecordedAction[] = [];
  const directory = {
    recorded,
    failRecording: false,
    record(tenantId: string, action: OperatorAction): void {
      if (directory.failRecording) throw new Error('the outbox is not available');
      recorded.push({ ...action, tenantId });
    },
    listTenants(limit: number, afterSlug: string | undefined, action: OperatorAction) {
      const page = [...tenants]
        // Plain comparison, as the filter below: slugs are lowercase ASCII.
        .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
        .filter((tenant) => afterSlug === undefined || tenant.slug > afterSlug)
        .slice(0, limit);
      for (const tenant of page) directory.record(tenant.id, action);
      return Promise.resolve(page);
    },
    findTenant(ref: { readonly slug: string } | { readonly id: string }, action: OperatorAction) {
      const tenant = tenants.find((candidate) =>
        'id' in ref ? candidate.id === ref.id : candidate.slug === ref.slug,
      );
      if (tenant !== undefined) directory.record(tenant.id, action);
      return Promise.resolve(tenant);
    },
    listMembers(tenantId: string, action: OperatorAction) {
      if (!tenants.some((tenant) => tenant.id === tenantId)) return Promise.resolve(undefined);
      directory.record(tenantId, action);
      return Promise.resolve(
        members
          .filter((member) => member.tenantId === tenantId)
          .map((member): Member => ({ subject: member.subject, since: member.since })),
      );
    },
  };
  return directory;
}
