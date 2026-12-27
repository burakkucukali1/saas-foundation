// The local realm's look: its login theme and languages (docs/adr/0026). Keycloak imports the realm
// file only into an empty database (`--import-realm` skips a realm that exists), so a machine set
// up before a change of these settings would never see it. `pnpm infra:up` therefore applies these
// settings, and only these, from the realm file to the running realm; nothing else is changed.
import type { SpawnSyncReturns } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { compose, type ComposeContext } from './compose.ts';

const realmLook = z.object({
  loginTheme: z.string().regex(/^[a-z][a-z0-9-]*$/),
  internationalizationEnabled: z.boolean(),
  supportedLocales: z.array(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/)).min(1),
  defaultLocale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
});
export type RealmLook = z.infer<typeof realmLook>;

/** The look settings of a realm representation; fails if one is missing or malformed. */
export function readRealmLook(realm: unknown): RealmLook {
  const look = realmLook.parse(realm);
  if (!look.supportedLocales.includes(look.defaultLocale)) {
    throw new Error(`defaultLocale ${look.defaultLocale} is not one of supportedLocales`);
  }
  return {
    loginTheme: look.loginTheme,
    internationalizationEnabled: look.internationalizationEnabled,
    supportedLocales: look.supportedLocales,
    defaultLocale: look.defaultLocale,
  };
}

export function realmFile(root: string, realmName: string): string {
  return path.join(root, 'infra', 'keycloak', 'realms', `${realmName}-realm.json`);
}

export function readRealmLookFile(root: string, realmName: string): RealmLook {
  return readRealmLook(JSON.parse(readFileSync(realmFile(root, realmName), 'utf8')) as unknown);
}

/**
 * A script for `bash -c <script> _ <realm>` inside the keycloak container: signs in to Keycloak's
 * admin CLI, then runs `command` (which may use "$cfg" and "$1"). It signs in as the bootstrap admin
 * of the container's own environment, on purpose and for the local stack only (docs/adr/0026): the
 * password goes through KC_CLI_PASSWORD, never an argument, and the CLI's token file is deleted.
 */
export function kcadmScript(command: string): string {
  return [
    'set -euo pipefail',
    'cfg=$(mktemp)',
    `trap 'rm -f "$cfg"' EXIT`,
    'KC_CLI_PASSWORD="$KC_BOOTSTRAP_ADMIN_PASSWORD" /opt/keycloak/bin/kcadm.sh config credentials --config "$cfg" --server http://localhost:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" >/dev/null',
    command,
  ].join('\n');
}

/** Updates the realm with the JSON on stdin; Keycloak changes only the fields it is given. */
export const APPLY_REALM_LOOK_SCRIPT = kcadmScript(
  '/opt/keycloak/bin/kcadm.sh update "realms/$1" --config "$cfg" -f -',
);

/** Runs a `kcadmScript` for a realm in the running keycloak container. */
export function runKcadm(
  context: ComposeContext,
  script: string,
  realmName: string,
  options: { readonly input?: string; readonly capture?: boolean } = {},
): SpawnSyncReturns<string> {
  return compose(
    context,
    ['exec', '-T', 'keycloak', 'bash', '-c', script, '_', realmName],
    options,
  );
}

/**
 * The realm file's login theme and languages, applied to the running realm: the import skips a
 * realm that exists already. Idempotent; changes no other setting. Returns the exit status.
 */
export function applyRealmLook(context: ComposeContext, realmName = context.config.name): number {
  const look = readRealmLookFile(context.root, context.config.name);
  return (
    runKcadm(context, APPLY_REALM_LOOK_SCRIPT, realmName, { input: JSON.stringify(look) }).status ??
    1
  );
}
