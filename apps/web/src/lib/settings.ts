// The settings area's addresses (docs/adr/0050, 0062): the same sections below /t/{slug}/settings, and
// below /account for a viewer without a tenant. Members, roles and activity are no settings: they are
// pages of the workspace (navigation.ts).

/** The sections, in the order of the navigation. */
export const SETTINGS_SECTIONS = ['general', 'profile', 'security', 'danger-zone'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Whose settings: a tenant's by its slug, or the account's alone. */
export interface SettingsScope {
  readonly tenantSlug?: string;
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
  return SETTINGS_SECTIONS.find((each) => each === section);
}

/** Where "Back" leads from a settings page: the tenant's page, or the app's home. */
export function settingsBackHref(pathname: string, home: string): string | undefined {
  if (settingsSectionOf(pathname) === undefined) return undefined;
  const slug = SETTINGS_PATH.exec(pathname)?.[1];
  // Still encoded, as it stands in the path.
  return slug === undefined ? home : `/t/${slug}`;
}
