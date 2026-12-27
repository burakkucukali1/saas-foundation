import { ROLE_NAME } from './tenant-schemas.ts';

// The rules of the role form, kept out of the component so they can be tested without a browser.
// The access service checks everything again; these only refuse early what it would refuse.

/** The permissions with `key` added or taken away, sorted and without repeats. */
export function toggled(chosen: readonly string[], key: string, on: boolean): string[] {
  const next = new Set(chosen);
  if (on) next.add(key);
  else next.delete(key);
  return [...next].sort();
}

/** Whether the form may be sent: a valid name and at least one permission. */
export function canSubmit(name: string, permissions: readonly string[]): boolean {
  return ROLE_NAME.test(name) && permissions.length > 0;
}

/**
 * The permissions an edit starts from: the role's, without those the catalog no longer has (the
 * service would refuse them; the form offers only the catalog's).
 */
export function editable(catalog: readonly string[], held: readonly string[]): string[] {
  const known = new Set(catalog);
  return [...new Set(held)].filter((key) => known.has(key)).sort();
}

/** Which message explains a refused create or edit, from the HTTP status the BFF answered. */
export function refusal(status: number | undefined): 'denied' | 'conflict' | 'failed' {
  if (status === 403) return 'denied';
  if (status === 409) return 'conflict';
  return 'failed';
}
