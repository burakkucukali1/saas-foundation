import { describe, expect, it } from 'vitest';
import { canSubmit, editable, refusal, toggled } from '../src/lib/role-form.ts';
import { newRoleSchema } from '../src/lib/tenant-schemas.ts';

// The rules of the role form: several permissions at once, edits that start from the role, and a
// message for each kind of refusal.

describe('the role form', () => {
  it('adds and takes away permissions, keeping them sorted and without repeats', () => {
    const chosen = toggled(toggled([], 'demo.items.write', true), 'demo.items.read', true);
    expect(chosen).toEqual(['demo.items.read', 'demo.items.write']);
    expect(toggled(chosen, 'demo.items.read', true)).toEqual(chosen);
    expect(toggled(chosen, 'demo.items.write', false)).toEqual(['demo.items.read']);
  });

  it('may be sent only with a valid name and at least one permission', () => {
    expect(canSubmit('editors', ['demo.items.read', 'demo.items.write'])).toBe(true);
    expect(canSubmit('editors', [])).toBe(false);
    expect(canSubmit('Editors', ['demo.items.read'])).toBe(false);
    expect(canSubmit('', ['demo.items.read'])).toBe(false);
  });

  it('starts an edit from the role’s permissions that the catalog still has', () => {
    expect(
      editable(
        ['demo.items.read', 'demo.items.write'],
        ['demo.items.write', 'demo.legacy.purge', 'demo.items.read'],
      ),
    ).toEqual(['demo.items.read', 'demo.items.write']);
  });

  it.each([
    [403, 'denied'],
    [409, 'conflict'],
    [422, 'failed'],
    [502, 'failed'],
    [undefined, 'failed'],
  ] as const)('explains a refusal with status %s as %s', (status, message) => {
    expect(refusal(status)).toBe(message);
  });

  it('accepts as many permissions as the access service allows, and no more', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => `demo.p${String(index)}.read`);
    expect(newRoleSchema.safeParse({ name: 'wide', permissions: many(200) }).success).toBe(true);
    expect(newRoleSchema.safeParse({ name: 'wide', permissions: many(201) }).success).toBe(false);
    expect(newRoleSchema.safeParse({ name: 'wide', permissions: [] }).success).toBe(false);
  });
});
