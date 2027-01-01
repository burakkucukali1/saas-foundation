import { DEFAULT_LOCALE } from '../i18n/locales.ts';
import type { Role } from './tenant-schemas.ts';

/**
 * What a role is called in a language (docs/adr/0060): its name there, else the one in the default
 * language, else its key.
 */
export function roleName(role: Pick<Role, 'key' | 'names'>, locale: string): string {
  return role.names[locale] ?? role.names[DEFAULT_LOCALE] ?? role.key;
}

/** Roles by their name in a language, as its alphabet orders them. */
export function byName<R extends Pick<Role, 'key' | 'names'>>(
  roles: readonly R[],
  locale: string,
): R[] {
  return [...roles].sort((a, b) => roleName(a, locale).localeCompare(roleName(b, locale), locale));
}
