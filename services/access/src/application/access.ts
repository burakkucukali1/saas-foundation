// Application layer: use cases. They depend on the domain and on ports (interfaces) that the
// infrastructure implements; never on Express, pg or other adapters.
//
// The access service guards its own operations with its own decisions: every use case but `decide`
// and `beginMemberRemoval` first checks that the caller holds the permission it needs in the
// tenant, deny by default. `beginMemberRemoval` is tenancy's alone; its HTTP handler checks the
// calling service (docs/adr/0034).
import {
  createRole,
  decide,
  editRole,
  mayHandOver,
  readsLikeSystemRole,
  sameRole,
  tenantPermissions,
  unknownPermissions,
  withNames,
  type Assignment,
  type Catalog,
  type DecisionQuery,
  type Grant,
  type OneNameRoleInput,
  type Role,
  type RoleInput,
  type RoleNames,
  type RoleRef,
  type Scope,
} from '../domain/access.ts';
import {
  assignmentsChanged,
  assignmentsChangedV2,
  roleChanged,
  roleChangedV2,
  type NamedRole,
  type OutgoingEvent,
} from './events.ts';
import { ACCESS_PERMISSIONS, mayAssign, resolveGrants, type SubjectGrants } from './grants.ts';

/**
 * Port for the roles and assignments of tenants. Two implementations: PostgreSQL (infrastructure)
 * and in memory (tests). Every method is scoped to one tenant and must never see or change another
 * tenant's data (docs/adr/0010). Changes are stored with the event that reports them, in one
 * transaction (docs/adr/0012).
 */
export interface AccessStore {
  grantsOf(tenantId: string, subject: string): Promise<SubjectGrants>;
  listRoles(tenantId: string): Promise<Role[]>;
  findRole(tenantId: string, roleId: string): Promise<Role | undefined>;
  /**
   * Throws AccessConflictError when the tenant already has a role of that name in some language. A new role changes
   * no decision (nobody holds it yet); its event is for the audit trail only.
   */
  addRole(tenantId: string, role: Role, event: OutgoingEvent): Promise<void>;
  /**
   * Deletes the role and its assignments, only while it is still `previous` (the caller's checks,
   * and the events' "before", were made against it): 'stale' when it changed meanwhile, 'missing'
   * when it is gone.
   */
  removeRole(
    tenantId: string,
    previous: Role,
    events: readonly OutgoingEvent[],
  ): Promise<RemoveRoleResult>;
  /**
   * Replaces the role's names and permissions with `next`, only while it is still `previous` (the
   * caller's checks were made against it): 'stale' when it changed meanwhile, 'missing' when it is
   * gone. Throws AccessConflictError when another role of the tenant has one of the new names.
   */
  updateRole(
    tenantId: string,
    previous: Role,
    next: Role,
    events: readonly OutgoingEvent[],
  ): Promise<UpdateResult>;
  /** Oldest first; only one subject's, and at most `limit`, when given. */
  listAssignments(tenantId: string, filter: AssignmentFilter): Promise<Assignment[]>;
  findAssignment(tenantId: string, id: string): Promise<Assignment | undefined>;
  /**
   * Throws AccessConflictError for an assignment that exists already, or while the subject's
   * removal is reserved (beginRemoval), and NotFoundError when its tenant role does not exist (any
   * more) in this tenant. The reservation and the assignment lock the subject's row, so one of the
   * two waits for the other and sees its result.
   */
  addAssignment(
    tenantId: string,
    assignment: Assignment,
    events: readonly OutgoingEvent[],
  ): Promise<void>;
  /**
   * Reserves the subject's removal from the tenant at membership `version` (docs/adr/0031): until
   * a membership event with this version or a later one, no assignment is given to it. 'holds-roles'
   * when it still holds an assignment (nothing is reserved), 'stale' when a membership change with
   * this version or a later one was applied already.
   */
  beginRemoval(tenantId: string, subject: string, version: number): Promise<BeginRemovalResult>;
  /**
   * Deletes the assignment, unless it is the tenant's last tenant-wide owner: the check and the
   * delete are one transaction, so two owners removing each other cannot both succeed.
   */
  removeAssignment(
    tenantId: string,
    id: string,
    events: readonly OutgoingEvent[],
  ): Promise<RemoveResult>;
}

export type RemoveResult = 'removed' | 'missing' | 'last-owner';

export type BeginRemovalResult = 'begun' | 'holds-roles' | 'stale';

export type UpdateResult = 'updated' | 'missing' | 'stale';

export type RemoveRoleResult = 'removed' | 'missing' | 'stale';

export interface AssignmentFilter {
  readonly subject?: string;
  readonly limit?: number;
}

/** One page of assignments; `hasMore` says the limit cut the list short. */
export interface AssignmentPage {
  readonly items: Assignment[];
  readonly hasMore: boolean;
}

export interface AccessDependencies {
  readonly store: AccessStore;
  readonly catalog: Catalog;
  readonly clock: () => Date;
  readonly newId: () => string;
}

export class AccessDeniedError extends Error {
  constructor() {
    super('Access denied.');
    this.name = 'AccessDeniedError';
  }
}

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} does not exist.`);
    this.name = 'NotFoundError';
  }
}

/** The conflicts a caller has to tell from "changed meanwhile": they do not go away by trying again. */
export type AccessConflictReason = 'last-owner' | 'name-taken';

export class AccessConflictError extends Error {
  readonly reason: AccessConflictReason | undefined;

  constructor(message: string, reason?: AccessConflictReason) {
    super(message);
    this.name = 'AccessConflictError';
    this.reason = reason;
  }
}

/** A role of the tenant, with the permissions it names that the catalog no longer has. */
export interface RoleView extends Role {
  readonly unknownPermissions: readonly string[];
}

export interface RoleList {
  readonly items: readonly RoleView[];
  readonly permissions: readonly string[];
}

export interface NewAssignment {
  readonly subject: string;
  readonly role: RoleRef;
  readonly scope: Scope;
}

/**
 * The declared return type of accessUseCases, not a port. `caller` is the verified token's subject,
 * `tenantId` the tenant of the request's path.
 */
export interface AccessUseCases {
  /** May the caller do this? Any authenticated caller may ask, and only about itself. */
  decide(caller: string, tenantId: string, query: DecisionQuery): Promise<boolean>;
  /**
   * Everything the caller may do tenant-wide, for an app that shows only what it allows. Any
   * authenticated caller may ask, and only about itself; a stranger to the tenant gets none.
   */
  permissionsOf(caller: string, tenantId: string): Promise<readonly string[]>;
  /** The tenant's roles, and every permission of the catalog (what a role may name). */
  listRoles(caller: string, tenantId: string): Promise<RoleList>;
  createRole(
    caller: string,
    tenantId: string,
    input: RoleInput | OneNameRoleInput,
    correlationId: string,
  ): Promise<RoleView>;
  deleteRole(
    caller: string,
    tenantId: string,
    roleId: string,
    correlationId: string,
  ): Promise<void>;
  updateRole(
    caller: string,
    tenantId: string,
    roleId: string,
    input: RoleInput | OneNameRoleInput,
    correlationId: string,
  ): Promise<RoleView>;
  listAssignments(
    caller: string,
    tenantId: string,
    filter: AssignmentFilter,
  ): Promise<AssignmentPage>;
  /**
   * May the caller give this role tenant-wide now? Resolves when it may, by the rules of
   * createAssignment; throws AccessDeniedError or NotFoundError when it may not. The tenancy
   * service asks before it stores an invitation that offers the role (docs/adr/0052).
   */
  checkAssignment(caller: string, tenantId: string, role: RoleRef): Promise<void>;
  createAssignment(
    caller: string,
    tenantId: string,
    input: NewAssignment,
    correlationId: string,
  ): Promise<Assignment>;
  deleteAssignment(
    caller: string,
    tenantId: string,
    assignmentId: string,
    correlationId: string,
  ): Promise<void>;
  /**
   * Reserves a member's removal before the tenancy service deletes the membership (docs/adr/0031):
   * refused (409) while the subject holds any role, and from then on no role is given to it.
   * Only the tenancy service calls it, with its own identity (docs/adr/0034): the presentation
   * refuses every other caller, a user's token included, so no user picks the version.
   */
  beginMemberRemoval(tenantId: string, subject: string, version: number): Promise<void>;
}

export function accessUseCases(dependencies: AccessDependencies): AccessUseCases {
  const { store, catalog } = dependencies;

  async function grantsOf(tenantId: string, subject: string): Promise<Grant[]> {
    return resolveGrants(await store.grantsOf(tenantId, subject), catalog);
  }

  /** The caller's grants, once it is known to hold `permission` tenant-wide; else AccessDeniedError. */
  async function requireTenantPermission(
    caller: string,
    tenantId: string,
    permission: string,
  ): Promise<Grant[]> {
    const grants = await grantsOf(tenantId, caller);
    if (!decide(grants, { permission }, catalog)) throw new AccessDeniedError();
    return grants;
  }

  /** A system role's names are taken: a tenant role called "owner" would pass for the owner. */
  function refuseSystemRoleNames(names: RoleNames): void {
    if (!readsLikeSystemRole(names, catalog)) return;
    throw new AccessConflictError('A system role has one of these names.', 'name-taken');
  }

  async function roleOf(
    tenantId: string,
    role: RoleRef,
  ): Promise<NamedRole & Pick<Role, 'permissions'>> {
    if (role.kind === 'system') {
      const permissions = catalog.systemRolePermissions(role.key);
      if (permissions === undefined) throw new NotFoundError(`System role ${role.key}`);
      const names = catalog.systemRoles().find((each) => each.key === role.key)?.names;
      return { key: role.key, names, permissions };
    }
    const found = await store.findRole(tenantId, role.roleId);
    if (found === undefined) throw new NotFoundError(`Role ${role.roleId}`);
    return found;
  }

  /**
   * The role, if the caller may give it for the scope; throws otherwise: the one rule of every way to
   * do it.
   */
  async function requireMayAssign(
    caller: string,
    tenantId: string,
    role: RoleRef,
    scope: Scope,
  ): Promise<NamedRole> {
    // Before the role is read: a caller without the permission does not learn which roles exist.
    const grants = await requireTenantPermission(
      caller,
      tenantId,
      ACCESS_PERMISSIONS.assignmentsManage,
    );
    const found = await roleOf(tenantId, role);
    if (!mayAssign(grants, role, found.permissions, scope, catalog)) throw new AccessDeniedError();
    return found;
  }

  function view(role: Role): RoleView {
    return { ...role, unknownPermissions: unknownPermissions(role.permissions, catalog) };
  }

  return {
    async decide(caller, tenantId, query) {
      return decide(await grantsOf(tenantId, caller), query, catalog);
    },

    async permissionsOf(caller, tenantId) {
      return tenantPermissions(await grantsOf(tenantId, caller), catalog);
    },

    async listRoles(caller, tenantId) {
      await requireTenantPermission(caller, tenantId, ACCESS_PERMISSIONS.rolesRead);
      return {
        items: (await store.listRoles(tenantId)).map(view),
        permissions: [...catalog.permissions()],
      };
    },

    async createRole(caller, tenantId, input, correlationId) {
      const grants = await requireTenantPermission(
        caller,
        tenantId,
        ACCESS_PERMISSIONS.rolesManage,
      );
      const now = dependencies.clock();
      const role = createRole(
        { id: dependencies.newId(), ...withNames(input, catalog) },
        catalog,
        now,
      );
      refuseSystemRoleNames(role.names);
      // A role with more than the caller holds would be a way to escalate once assigned.
      if (!mayHandOver(grants, role.permissions, { kind: 'tenant' }, catalog)) {
        throw new AccessDeniedError();
      }
      await store.addRole(
        tenantId,
        role,
        roleChangedV2({ change: 'created', after: role }, caller, correlationId, now),
      );
      return view(role);
    },

    async deleteRole(caller, tenantId, roleId, correlationId) {
      const grants = await requireTenantPermission(
        caller,
        tenantId,
        ACCESS_PERMISSIONS.rolesManage,
      );
      const role = await store.findRole(tenantId, roleId);
      if (role === undefined) throw new NotFoundError(`Role ${roleId}`);
      if (!mayHandOver(grants, role.permissions, { kind: 'tenant' }, catalog)) {
        throw new AccessDeniedError();
      }
      const now = dependencies.clock();
      const result = await store.removeRole(tenantId, role, [
        roleChanged(roleId, correlationId, now),
        roleChangedV2({ change: 'deleted', before: role }, caller, correlationId, now),
      ]);
      if (result === 'missing') throw new NotFoundError(`Role ${roleId}`);
      if (result === 'stale') {
        throw new AccessConflictError('The role was changed meanwhile; load it again.');
      }
    },

    async updateRole(caller, tenantId, roleId, input, correlationId) {
      const grants = await requireTenantPermission(
        caller,
        tenantId,
        ACCESS_PERMISSIONS.rolesManage,
      );
      const existing = await store.findRole(tenantId, roleId);
      if (existing === undefined) throw new NotFoundError(`Role ${roleId}`);
      const edited = editRole(existing, withNames(input, catalog, existing), catalog);
      // Also when only the permissions change: a role named so before the rule gets another name now.
      refuseSystemRoleNames(edited.names);
      // The caller must hold what the role grants today (or a manager could strip a stronger role)
      // and what it will grant (or the edit would escalate whoever holds it).
      const touched = [...new Set([...existing.permissions, ...edited.permissions])];
      if (!mayHandOver(grants, touched, { kind: 'tenant' }, catalog)) {
        throw new AccessDeniedError();
      }
      if (sameRole(existing, edited)) return view(existing);
      const now = dependencies.clock();
      const result = await store.updateRole(tenantId, existing, edited, [
        roleChanged(roleId, correlationId, now),
        roleChangedV2(
          { change: 'updated', before: existing, after: edited },
          caller,
          correlationId,
          now,
        ),
      ]);
      if (result === 'missing') throw new NotFoundError(`Role ${roleId}`);
      if (result === 'stale') {
        throw new AccessConflictError('The role was changed meanwhile; load it again.');
      }
      return view(edited);
    },

    async listAssignments(caller, tenantId, filter) {
      await requireTenantPermission(caller, tenantId, ACCESS_PERMISSIONS.assignmentsRead);
      if (filter.limit === undefined) {
        return { items: await store.listAssignments(tenantId, filter), hasMore: false };
      }
      // One more than asked for tells whether there are more.
      const items = await store.listAssignments(tenantId, { ...filter, limit: filter.limit + 1 });
      return { items: items.slice(0, filter.limit), hasMore: items.length > filter.limit };
    },

    async checkAssignment(caller, tenantId, role) {
      await requireMayAssign(caller, tenantId, role, { kind: 'tenant' });
    },

    async createAssignment(caller, tenantId, input, correlationId) {
      const role = await requireMayAssign(caller, tenantId, input.role, input.scope);
      const now = dependencies.clock();
      const assignment: Assignment = { id: dependencies.newId(), ...input, createdAt: now };
      await store.addAssignment(tenantId, assignment, [
        assignmentsChanged(input.subject, correlationId, now),
        assignmentsChangedV2({ change: 'given', assignment, role }, caller, correlationId, now),
      ]);
      return assignment;
    },

    async deleteAssignment(caller, tenantId, assignmentId, correlationId) {
      const grants = await requireTenantPermission(
        caller,
        tenantId,
        ACCESS_PERMISSIONS.assignmentsManage,
      );
      const assignment = await store.findAssignment(tenantId, assignmentId);
      if (assignment === undefined) throw new NotFoundError(`Assignment ${assignmentId}`);
      // Taking a role away needs the same as giving it: otherwise a manager could strip an owner.
      const role = await roleOf(tenantId, assignment.role).catch((error: unknown) => {
        // A system role the catalog dropped grants nothing; it may go.
        if (error instanceof NotFoundError && assignment.role.kind === 'system') {
          return { key: assignment.role.key, permissions: [] };
        }
        throw error;
      });
      if (!mayHandOver(grants, role.permissions, assignment.scope, catalog)) {
        throw new AccessDeniedError();
      }
      const now = dependencies.clock();
      const result = await store.removeAssignment(tenantId, assignmentId, [
        assignmentsChanged(assignment.subject, correlationId, now),
        assignmentsChangedV2({ change: 'taken', assignment, role }, caller, correlationId, now),
      ]);
      if (result === 'last-owner') {
        throw new AccessConflictError('The tenant’s last owner cannot be removed.', 'last-owner');
      }
      if (result === 'missing') throw new NotFoundError(`Assignment ${assignmentId}`);
    },

    async beginMemberRemoval(tenantId, subject, version) {
      const result = await store.beginRemoval(tenantId, subject, version);
      if (result === 'holds-roles') {
        throw new AccessConflictError('The member still holds roles in the tenant.');
      }
      if (result === 'stale') {
        throw new AccessConflictError('A later membership change of the member was applied.');
      }
    },
  };
}
