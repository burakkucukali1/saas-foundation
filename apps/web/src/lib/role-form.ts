import { LOCALES, type Locale } from '../i18n/locales.ts';
import { MAX_ROLE_NAME, type Role, type Roles } from './tenant-schemas.ts';

// The rules of the role form, kept out of the component so they can be tested without a browser.
// The access service checks everything again; these only refuse early what it would refuse.

/** What the form holds while someone types: a name for every language, maybe still empty. */
export type NameDraft = Readonly<Record<Locale, string>>;
export type NameProblem = 'missing' | 'invalid' | 'taken';
export type NameProblems = Readonly<Partial<Record<Locale, NameProblem>>>;

/** The names an edit starts from: the role's, and none where it has none yet. */
export function draftOf(names: Role['names'] = {}): NameDraft {
  const { en = '', de = '', tr = '' } = names;
  return { en, de, tr };
}

/** As the access service refuses them: characters nobody sees, and separators of lines. */
const REFUSED = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** What is wrong with each name; a language without a problem is left out. `others`: names in use. */
export function nameProblems(
  names: NameDraft,
  others: readonly Pick<Role, 'names'>[],
): NameProblems {
  const problems: Partial<Record<Locale, NameProblem>> = {};
  for (const locale of LOCALES) {
    const name = names[locale].trim();
    const folded = name.toLocaleLowerCase(locale);
    if (name === '') problems[locale] = 'missing';
    else if (name.length > MAX_ROLE_NAME || REFUSED.test(name)) problems[locale] = 'invalid';
    else if (others.some((other) => other.names[locale]?.toLocaleLowerCase(locale) === folded)) {
      problems[locale] = 'taken';
    }
  }
  return problems;
}

/**
 * The names a role may not take: those of the workspace's other roles in the same language, and those
 * of the system roles in any.
 */
export function namesInUse(
  roles: Pick<Roles, 'systemRoles' | 'items'>,
  ownId?: string,
): Pick<Role, 'names'>[] {
  const system = roles.systemRoles
    .flatMap((role) => Object.values(role.names))
    .map((name) => ({ names: Object.fromEntries(LOCALES.map((locale) => [locale, name])) }));
  return [...system, ...roles.items.filter((role) => role.id !== ownId)];
}

/** The first language with a problem, in the order of the tabs. */
export function firstProblem(problems: NameProblems): Locale | undefined {
  return LOCALES.find((locale) => problems[locale] !== undefined);
}

/** The permissions with `key` added or taken away, sorted and without repeats. */
export function toggled(chosen: readonly string[], key: string, on: boolean): string[] {
  const next = new Set(chosen);
  if (on) next.add(key);
  else next.delete(key);
  return [...next].sort();
}

/**
 * The permissions an edit starts from: the role's, without those the catalog no longer has (the
 * service would refuse them; the form offers only the catalog's).
 */
export function editable(catalog: readonly string[], held: readonly string[]): string[] {
  const known = new Set(catalog);
  return [...new Set(held)].filter((key) => known.has(key)).sort();
}

/** The permissions by area (the service that checks them), in the order of the catalog. */
export function byArea(permissions: readonly string[]): [area: string, keys: string[]][] {
  const areas = new Map<string, string[]>();
  for (const key of permissions) {
    const area = key.split('.', 1)[0] ?? key;
    areas.set(area, [...(areas.get(area) ?? []), key]);
  }
  return [...areas];
}
