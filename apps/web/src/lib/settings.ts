// The settings area's addresses (docs/adr/0050, 0058). Of a tenant, below /t/{slug}/settings; and of
// the account alone, below /account, for a viewer without a tenant: without the tenant's own sections.

const TENANT_SECTIONS = ['members', 'roles', 'activity'] as const;
export const SETTINGS_SECTIONS = [
  'general',
  ...TENANT_SECTIONS,
  'profile',
  'security',
  'danger-zone',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Whose settings: a tenant's by its slug, or the account's alone. */
export interface SettingsScope {
  readonly tenantSlug?: string;
}

/** The sections of a scope, in the order of the navigation. */
export function settingsSections({ tenantSlug }: SettingsScope): readonly SettingsSection[] {
  if (tenantSlug !== undefined) return SETTINGS_SECTIONS;
  const ofTenant: readonly SettingsSection[] = TENANT_SECTIONS;
  return SETTINGS_SECTIONS.filter((section) => !ofTenant.includes(section));
}

/** The address of a section. The account's profile is /account itself, as before the settings area. */
export function settingsHref({ tenantSlug }: SettingsScope, section: SettingsSection): string {
  if (tenantSlug !== undefined) {
    return `/t/${encodeURIComponent(tenantSlug)}/settings/${section}`;
  }
  return section === 'profile' ? '/account' : `/account/${section}`;
}

const SETTINGS_PATH = /^(?:\/account|\/t\/([^/]+)\/settings)(?:\/([^/]+))?\/?$/;

/** The section a path shows; undefined on a page that is not one of the settings. */
export function settingsSectionOf(pathname: string): SettingsSection | undefined {
  const match = SETTINGS_PATH.exec(pathname);
  if (match === null) return undefined;
  const section = match[2] ?? (match[1] === undefined ? 'profile' : 'general');
  const [, tenantSlug] = match;
  return settingsSections(tenantSlug === undefined ? {} : { tenantSlug }).find(
    (each) => each === section,
  );
}

/** Where "Back" leads from a settings page: the tenant's page, or the app's home. */
export function settingsBackHref(pathname: string, home: string): string | undefined {
  if (settingsSectionOf(pathname) === undefined) return undefined;
  const slug = SETTINGS_PATH.exec(pathname)?.[1];
  // Still encoded, as it stands in the path.
  return slug === undefined ? home : `/t/${slug}`;
}
