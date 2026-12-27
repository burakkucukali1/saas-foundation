import { describe, expect, it } from 'vitest';
import {
  AccessRuleError,
  createRole,
  decide,
  editRole,
  mayHandOver,
  sameRole,
  unknownPermissions,
  type DecisionQuery,
  type Grant,
  type Scope,
} from '../src/domain/access.ts';
import { NOW, READ, REMOVED, REPORTS, testCatalog, WRITE } from './support/fixtures.ts';

// The permission × role × scope matrix (Stage 7 acceptance criterion). Every cell of the product is
// checked against an explicit list of what each role and scope allows; anything not listed must be
// denied, so a rule that allows too much fails as surely as one that allows too little.

const ROLES = {
  none: [],
  viewer: [READ],
  editor: [READ, WRITE],
  owner: [READ, WRITE, REPORTS],
  /** A role that still names a permission the catalog dropped. */
  legacy: [READ, REMOVED],
} as const satisfies Record<string, readonly string[]>;

const SCOPES = {
  tenant: { kind: 'tenant' },
  item1: { kind: 'resource', type: 'item', id: '1' },
} as const satisfies Record<string, Scope>;

const PERMISSIONS = [READ, WRITE, REPORTS, REMOVED, 'demo.items.unknown'] as const;

/** What a request is about: the whole tenant or one resource. */
const TARGETS = {
  tenant: undefined,
  item1: { type: 'item', id: '1' },
  item2: { type: 'item', id: '2' },
  // Same id, another type: must not match.
  report1: { type: 'report', id: '1' },
} as const satisfies Record<string, DecisionQuery['resource']>;

type Cell = `${(typeof PERMISSIONS)[number]}@${keyof typeof TARGETS}`;

/** The only allowed cells per role and scope. */
const ALLOWED: Record<keyof typeof ROLES, Record<keyof typeof SCOPES, readonly Cell[]>> = {
  none: { tenant: [], item1: [] },
  viewer: {
    tenant: [`${READ}@tenant`, `${READ}@item1`, `${READ}@item2`, `${READ}@report1`],
    item1: [`${READ}@item1`],
  },
  editor: {
    tenant: [
      `${READ}@tenant`,
      `${READ}@item1`,
      `${READ}@item2`,
      `${READ}@report1`,
      `${WRITE}@tenant`,
      `${WRITE}@item1`,
      `${WRITE}@item2`,
      `${WRITE}@report1`,
    ],
    item1: [`${READ}@item1`, `${WRITE}@item1`],
  },
  owner: {
    tenant: ([READ, WRITE, REPORTS] as const).flatMap((permission) =>
      (['tenant', 'item1', 'item2', 'report1'] as const).map(
        (target): Cell => `${permission}@${target}`,
      ),
    ),
    item1: [`${READ}@item1`, `${WRITE}@item1`, `${REPORTS}@item1`],
  },
  legacy: {
    tenant: [`${READ}@tenant`, `${READ}@item1`, `${READ}@item2`, `${READ}@report1`],
    item1: [`${READ}@item1`],
  },
};

const rows = Object.entries(ROLES).flatMap(([role, permissions]) =>
  Object.entries(SCOPES).flatMap(([scope, scopeValue]) =>
    PERMISSIONS.flatMap((permission) =>
      Object.entries(TARGETS).map(([target, resource]) => ({
        role: role as keyof typeof ROLES,
        scope: scope as keyof typeof SCOPES,
        grant: { permissions, scope: scopeValue } satisfies Grant,
        query: { permission, resource } satisfies DecisionQuery,
        cell: `${permission}@${target}` as Cell,
      })),
    ),
  ),
);

describe('the permission × role × scope matrix', () => {
  it('covers every combination', () => {
    expect(rows).toHaveLength(5 * 2 * 5 * 4);
  });

  it.each(rows)('$role@$scope asking $cell', ({ role, scope, grant, query, cell }) => {
    expect(decide([grant], query, testCatalog)).toBe(ALLOWED[role][scope].includes(cell));
  });
});

describe('decide', () => {
  it('denies by default: no grants, no decision', () => {
    expect(decide([], { permission: READ }, testCatalog)).toBe(false);
  });

  it('allows when any of several grants covers the request', () => {
    const grants: Grant[] = [
      { permissions: [READ], scope: SCOPES.item1 },
      { permissions: [WRITE], scope: { kind: 'resource', type: 'item', id: '2' } },
    ];
    expect(decide(grants, { permission: WRITE, resource: TARGETS.item2 }, testCatalog)).toBe(true);
    expect(decide(grants, { permission: WRITE, resource: TARGETS.item1 }, testCatalog)).toBe(false);
  });
});

describe('roles', () => {
  it('flags the permissions the catalog no longer has', () => {
    expect(unknownPermissions(ROLES.legacy, testCatalog)).toEqual([REMOVED]);
    expect(unknownPermissions(ROLES.owner, testCatalog)).toEqual([]);
  });

  it('creates a role with its permissions deduplicated and sorted', () => {
    const role = createRole(
      { id: 'r1', name: 'editors', permissions: [WRITE, READ, WRITE] },
      testCatalog,
      NOW,
    );
    expect(role).toEqual({ id: 'r1', name: 'editors', permissions: [READ, WRITE], createdAt: NOW });
  });

  it.each([
    ['an invalid name', 'Editors', [READ]],
    ['no permissions', 'editors', []],
    ['a permission outside the catalog', 'editors', [READ, REMOVED]],
    [
      'too many permissions',
      'editors',
      Array.from({ length: 201 }, (_, i) => `demo.x.p${String(i)}`),
    ],
  ])('refuses a role with %s', (_case, name, permissions) => {
    expect(() => createRole({ id: 'r1', name, permissions }, testCatalog, NOW)).toThrow(
      AccessRuleError,
    );
  });

  it('edits a role, keeping its id and creation time, under the same rules as a new one', () => {
    const role = createRole({ id: 'r1', name: 'editors', permissions: [READ] }, testCatalog, NOW);
    const later = new Date('2030-01-01T00:00:00Z');
    expect(
      editRole(
        { ...role, createdAt: later },
        { name: 'writers', permissions: [WRITE, READ] },
        testCatalog,
      ),
    ).toEqual({ id: 'r1', name: 'writers', permissions: [READ, WRITE], createdAt: later });
    expect(() => editRole(role, { name: 'writers', permissions: [REMOVED] }, testCatalog)).toThrow(
      AccessRuleError,
    );
  });

  it('sees an edit as no change when name and permission set are the same', () => {
    const role = createRole(
      { id: 'r1', name: 'editors', permissions: [READ, WRITE] },
      testCatalog,
      NOW,
    );
    expect(sameRole(role, { ...role, permissions: [WRITE, READ, WRITE] })).toBe(true);
    expect(sameRole(role, { ...role, name: 'writers' })).toBe(false);
    expect(sameRole(role, { ...role, permissions: [READ] })).toBe(false);
    expect(sameRole(role, { ...role, permissions: [READ, REPORTS] })).toBe(false);
  });
});

describe('no escalation', () => {
  const editorEverywhere: Grant[] = [{ permissions: [READ, WRITE], scope: SCOPES.tenant }];
  const editorOfItem1: Grant[] = [{ permissions: [READ, WRITE], scope: SCOPES.item1 }];

  it('lets a caller hand over what it holds, in a scope it covers', () => {
    expect(mayHandOver(editorEverywhere, [READ], SCOPES.tenant, testCatalog)).toBe(true);
    expect(mayHandOver(editorEverywhere, [READ, WRITE], SCOPES.item1, testCatalog)).toBe(true);
    expect(mayHandOver(editorOfItem1, [READ], SCOPES.item1, testCatalog)).toBe(true);
  });

  it('refuses a permission the caller does not hold', () => {
    expect(mayHandOver(editorEverywhere, [READ, REPORTS], SCOPES.tenant, testCatalog)).toBe(false);
  });

  it('refuses a scope wider than the caller’s', () => {
    expect(mayHandOver(editorOfItem1, [READ], SCOPES.tenant, testCatalog)).toBe(false);
    const item2: Scope = { kind: 'resource', type: 'item', id: '2' };
    expect(mayHandOver(editorOfItem1, [READ], item2, testCatalog)).toBe(false);
  });

  it('does not require permissions that grant nothing', () => {
    expect(mayHandOver(editorEverywhere, [READ, REMOVED], SCOPES.tenant, testCatalog)).toBe(true);
  });
});
