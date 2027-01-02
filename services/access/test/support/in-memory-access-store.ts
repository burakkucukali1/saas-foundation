import {
  AccessConflictError,
  NotFoundError,
  type AccessStore,
} from '../../src/application/access.ts';
import type { OutgoingEvent } from '../../src/application/events.ts';
import type { StoredGrant } from '../../src/application/grants.ts';
import {
  isTenantOwner,
  type Assignment,
  type Role,
  type RoleRef,
  type Scope,
} from '../../src/domain/access.ts';

/** Stand-in for the PostgreSQL store, with its rules: one map per tenant, unique names, cascade. */
export interface InMemoryAccessStore extends AccessStore {
  /** Events "written to the outbox", with their tenant, in order. */
  readonly events: (OutgoingEvent & { readonly tenantId: string })[];
  /** Makes the subject a member, as the tenancy service's event does. */
  join(tenantId: string, subject: string): void;
  /** Ends the membership and keeps the roles, as if the event had not taken them. */
  leave(tenantId: string, subject: string): void;
}

interface TenantData {
  readonly roles: Map<string, Role>;
  readonly assignments: Map<string, Assignment>;
  /** Per subject: the membership version and whether a removal is reserved. */
  readonly memberships: Map<string, { version: number; removing: boolean }>;
  readonly members: Set<string>;
}

function sameRole(a: RoleRef, b: RoleRef): boolean {
  if (a.kind === 'system' && b.kind === 'system') return a.key === b.key;
  if (a.kind === 'tenant' && b.kind === 'tenant') return a.roleId === b.roleId;
  return false;
}

/** Has one of the other roles one of the names, in the same language and whatever the case? */
function nameTaken(roles: Iterable<Role>, role: Role): boolean {
  return [...roles].some(
    (other) =>
      other.id !== role.id &&
      Object.entries(role.names).some(
        ([locale, name]) =>
          other.names[locale]?.toLocaleLowerCase(locale) === name.toLocaleLowerCase(locale),
      ),
  );
}

/** The compare of the store's compare-and-set: the same names and the same permissions, in order. */
function sameState(current: Role, previous: Role): boolean {
  return (
    JSON.stringify(current.names) === JSON.stringify(previous.names) &&
    current.permissions.join('\n') === previous.permissions.join('\n')
  );
}

function sameScope(a: Scope, b: Scope): boolean {
  if (a.kind === 'tenant' || b.kind === 'tenant') return a.kind === b.kind;
  return a.type === b.type && a.id === b.id;
}

export function inMemoryAccessStore(): InMemoryAccessStore {
  const tenants = new Map<string, TenantData>();
  const events: (OutgoingEvent & { readonly tenantId: string })[] = [];
  const locks = new Map<string, Promise<unknown>>();

  function data(tenantId: string): TenantData {
    let found = tenants.get(tenantId);
    if (found === undefined) {
      found = {
        roles: new Map(),
        assignments: new Map(),
        memberships: new Map(),
        members: new Set(),
      };
      tenants.set(tenantId, found);
    }
    return found;
  }

  return {
    events,
    join(tenantId, subject) {
      data(tenantId).members.add(subject);
    },
    leave(tenantId, subject) {
      data(tenantId).members.delete(subject);
    },
    // One after another per tenant, as the database's lock makes them; nothing is undone. With `this`,
    // a test can replace single operations of the store.
    exclusively(tenantId, work) {
      const run = () => work(this);
      const next = (locks.get(tenantId) ?? Promise.resolve()).then(run, run);
      locks.set(
        tenantId,
        next.catch(() => undefined),
      );
      return next;
    },
    grantsOf(tenantId, subject) {
      const { roles, assignments, members } = data(tenantId);
      return Promise.resolve({
        member: members.has(subject),
        assignments: [...assignments.values()]
          .filter((assignment) => assignment.subject === subject)
          .map((assignment): StoredGrant => ({
            role: assignment.role,
            permissions:
              assignment.role.kind === 'tenant'
                ? roles.get(assignment.role.roleId)?.permissions
                : undefined,
            scope: assignment.scope,
          })),
      });
    },
    async grantsOfAll(tenantId, subjects) {
      return new Map(
        await Promise.all(
          subjects.map(async (each) => [each, await this.grantsOf(tenantId, each)] as const),
        ),
      );
    },
    listRoles(tenantId) {
      return Promise.resolve(
        [...data(tenantId).roles.values()].sort(
          (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
        ),
      );
    },
    findRole(tenantId, roleId) {
      return Promise.resolve(data(tenantId).roles.get(roleId));
    },
    addRole(tenantId, role, event) {
      const { roles } = data(tenantId);
      if (nameTaken(roles.values(), role)) {
        return Promise.reject(new AccessConflictError(`duplicate role ${role.key}`, 'name-taken'));
      }
      roles.set(role.id, role);
      events.push({ ...event, tenantId });
      return Promise.resolve();
    },
    removeRole(tenantId, previous, removed) {
      const { roles, assignments } = data(tenantId);
      const current = roles.get(previous.id);
      if (current === undefined) return Promise.resolve('missing');
      if (!sameState(current, previous)) return Promise.resolve('stale');
      roles.delete(previous.id);
      for (const [id, assignment] of assignments) {
        if (assignment.role.kind === 'tenant' && assignment.role.roleId === previous.id) {
          assignments.delete(id);
        }
      }
      for (const event of removed) events.push({ ...event, tenantId });
      return Promise.resolve('removed');
    },
    updateRole(tenantId, previous, next, updated) {
      const { roles } = data(tenantId);
      const current = roles.get(previous.id);
      if (current === undefined) return Promise.resolve('missing');
      if (!sameState(current, previous)) return Promise.resolve('stale');
      if (nameTaken(roles.values(), next)) {
        return Promise.reject(new AccessConflictError(`duplicate role ${next.key}`, 'name-taken'));
      }
      roles.set(next.id, next);
      for (const event of updated) events.push({ ...event, tenantId });
      return Promise.resolve('updated');
    },
    listAssignments(tenantId, filter) {
      return Promise.resolve(
        [...data(tenantId).assignments.values()]
          .filter(
            (assignment) => filter.subject === undefined || assignment.subject === filter.subject,
          )
          .slice(0, filter.limit),
      );
    },
    findAssignment(tenantId, id) {
      return Promise.resolve(data(tenantId).assignments.get(id));
    },
    addAssignment(tenantId, assignment, added) {
      const { roles, assignments, memberships } = data(tenantId);
      const { role } = assignment;
      if (memberships.get(assignment.subject)?.removing === true) {
        return Promise.reject(new AccessConflictError('being removed'));
      }
      if (role.kind === 'tenant' && !roles.has(role.roleId)) {
        return Promise.reject(new NotFoundError(`Role ${role.roleId}`));
      }
      const duplicate = [...assignments.values()].some(
        (other) =>
          other.subject === assignment.subject &&
          sameRole(other.role, role) &&
          sameScope(other.scope, assignment.scope),
      );
      if (duplicate) return Promise.reject(new AccessConflictError('duplicate assignment'));
      assignments.set(assignment.id, assignment);
      events.push(...added.map((event) => ({ ...event, tenantId })));
      return Promise.resolve();
    },
    beginRemoval(tenantId, subject, version) {
      const { assignments, memberships } = data(tenantId);
      if ((memberships.get(subject)?.version ?? 0) >= version) return Promise.resolve('stale');
      if ([...assignments.values()].some((assignment) => assignment.subject === subject)) {
        return Promise.resolve('holds-roles');
      }
      memberships.set(subject, { version, removing: true });
      return Promise.resolve('begun');
    },
    removeAssignment(tenantId, id, removed) {
      const { assignments } = data(tenantId);
      const assignment = assignments.get(id);
      if (assignment === undefined) return Promise.resolve('missing');
      const owners = [...assignments.values()].filter(isTenantOwner);
      if (isTenantOwner(assignment) && owners.length <= 1) return Promise.resolve('last-owner');
      assignments.delete(id);
      events.push(...removed.map((event) => ({ ...event, tenantId })));
      return Promise.resolve('removed');
    },
  };
}
