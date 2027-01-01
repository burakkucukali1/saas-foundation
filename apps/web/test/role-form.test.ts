import { describe, expect, it } from 'vitest';
import {
  byArea,
  draftOf,
  editable,
  firstProblem,
  nameProblems,
  namesInUse,
  toggled,
} from '../src/lib/role-form.ts';
import { byName, roleName } from '../src/lib/role-name.ts';
import { newRoleSchema } from '../src/lib/tenant-schemas.ts';
import { named, OWNER, roleOf } from './support/roles.ts';

// The rules of the role form: several permissions at once, and edits that start from the
// role.

describe('the role form', () => {
  it('adds and takes away permissions, keeping them sorted and without repeats', () => {
    const chosen = toggled(toggled([], 'demo.items.write', true), 'demo.items.read', true);
    expect(chosen).toEqual(['demo.items.read', 'demo.items.write']);
    expect(toggled(chosen, 'demo.items.read', true)).toEqual(chosen);
    expect(toggled(chosen, 'demo.items.write', false)).toEqual(['demo.items.read']);
  });

  it('wants a name in every language, and names the first tab with a problem', () => {
    const names = { en: 'Shift Lead', de: 'Schichtführung', tr: 'Vardiya Şefi' };
    expect(nameProblems(names, [])).toEqual({});
    expect(firstProblem({})).toBeUndefined();
    const problems = nameProblems({ ...names, de: 'x'.repeat(64), tr: '  ' }, []);
    expect(problems).toEqual({ de: 'invalid', tr: 'missing' });
    expect(firstProblem(problems)).toBe('de');
    expect(nameProblems({ ...names, en: 'Shift\nLead' }, [])).toEqual({ en: 'invalid' });
    expect(nameProblems({ ...names, en: 'Shift Lead\uFE0F' }, [])).toEqual({ en: 'invalid' });
    expect(nameProblems(draftOf(), [])).toEqual({ en: 'missing', de: 'missing', tr: 'missing' });
  });

  it('refuses a name another role has in that language, whatever the case', () => {
    const own = roleOf('0c000000-0000-4000-8000-000000000001', 'editors');
    const other = { ...own, id: '0c000000-0000-4000-8000-000000000002', names: named('writers') };
    const roles = { systemRoles: [OWNER], items: [own, other] };
    const problemsOf = (names: Partial<ReturnType<typeof draftOf>>, ownId?: string) =>
      nameProblems({ en: 'a', de: 'b', tr: 'c', ...names }, namesInUse(roles, ownId));
    expect(problemsOf({ de: 'WRITERS' })).toEqual({ de: 'taken' });
    // The system role's, with the Turkish letters, and in any language.
    expect(problemsOf({ tr: 'SAHİP' })).toEqual({ tr: 'taken' });
    expect(problemsOf({ en: 'Sahip' })).toEqual({ en: 'taken' });
    // An edit may keep its own names.
    expect(problemsOf(draftOf(own.names), own.id)).toEqual({});
    expect(problemsOf(draftOf(own.names))).toEqual({ en: 'taken', de: 'taken', tr: 'taken' });
  });

  it('starts an edit with no name where the role has none yet', () => {
    expect(draftOf({ en: 'Editors' })).toEqual({ en: 'Editors', de: '', tr: '' });
  });

  it('groups the permissions by the service that checks them, in their order', () => {
    expect(byArea(['demo.items.read', 'other.things.read', 'demo.items.write'])).toEqual([
      ['demo', ['demo.items.read', 'demo.items.write']],
      ['other', ['other.things.read']],
    ]);
  });

  it('starts an edit from the role’s permissions that the catalog still has', () => {
    expect(
      editable(
        ['demo.items.read', 'demo.items.write'],
        ['demo.items.write', 'demo.legacy.purge', 'demo.items.read'],
      ),
    ).toEqual(['demo.items.read', 'demo.items.write']);
  });

  it('accepts as many permissions as the access service allows, and no more', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => `demo.p${String(index)}.read`);
    expect(newRoleSchema.safeParse({ names: named('wide'), permissions: many(190) }).success).toBe(
      true,
    );
    expect(newRoleSchema.safeParse({ names: named('wide'), permissions: many(191) }).success).toBe(
      false,
    );
    expect(newRoleSchema.safeParse({ names: named('wide'), permissions: [] }).success).toBe(false);
  });

  it('accepts a name for every language of the app, without the space around it, and no other', () => {
    const body = (names: unknown) => ({ names, permissions: ['demo.items.read'] });
    expect(newRoleSchema.parse(body({ ...named('Editors'), en: ' Editors ' })).names.en).toBe(
      'Editors',
    );
    for (const names of [
      { en: 'Editors', de: 'Redaktion' },
      { ...named('Editors'), fr: 'Rédaction' },
      { ...named('Editors'), tr: ' ' },
      named('x'.repeat(64)),
      'Editors',
    ]) {
      expect(newRoleSchema.safeParse(body(names)).success).toBe(false);
    }
  });
});

describe('the name of a role', () => {
  const role = { key: 'editors-0c000000', names: { en: 'Editors', de: 'Redaktion' } };

  it('is the one of the language, else of the default language, else the key', () => {
    expect(roleName(role, 'de')).toBe('Redaktion');
    expect(roleName(role, 'tr')).toBe('Editors');
    expect(roleName({ ...role, names: {} }, 'tr')).toBe('editors-0c000000');
  });

  it('orders a list as the alphabet of the language does', () => {
    const items = ['Zeynep', 'Çınar', 'Cem', 'Deniz'].map((name) => roleOf(name, name));
    expect(byName(items, 'tr').map((each) => each.key)).toEqual([
      'Cem',
      'Çınar',
      'Deniz',
      'Zeynep',
    ]);
  });
});
