// What `pnpm infra:up` applies to the running realm: its look (docs/adr/0026, 0048), its mail server,
// the services' own clients (docs/adr/0034), the user profile and the users' client roles
// (docs/adr/0050). Keycloak imports the realm file only into an empty database (`--import-realm`
// skips a realm that exists), so a machine set up before a change of these would never see it.
// Nothing else of the realm is changed, but for keycloak-two-factor.ts (docs/adr/0053).
import type { SpawnSyncReturns } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { compose, type ComposeContext } from './compose.ts';
import { localEmailProvider, realmSmtpServer } from './email-provider.ts';

const realmLook = z.object({
  loginTheme: z.string().regex(/^[a-z][a-z0-9-]*$/),
  /** The emails Keycloak sends itself (docs/adr/0048). */
  emailTheme: z.string().regex(/^[a-z][a-z0-9-]*$/),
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
    emailTheme: look.emailTheme,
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

/** Runs a `kcadmScript` for a realm in the running keycloak container; `args` become $2, $3, … */
export function runKcadm(
  context: ComposeContext,
  script: string,
  realmName: string,
  options: {
    readonly input?: string;
    readonly capture?: boolean;
    readonly args?: readonly string[];
  } = {},
): SpawnSyncReturns<string> {
  return compose(
    context,
    ['exec', '-T', 'keycloak', 'bash', '-c', script, '_', realmName, ...(options.args ?? [])],
    options,
  );
}

/** A client of a service's own identity (docs/adr/0034), as the realm file defines it. */
export interface ServiceClient {
  readonly clientId: string;
  /** The .env key its `${…}` secret placeholder names. */
  readonly secretKey: string;
  readonly representation: Readonly<Record<string, unknown>>;
}

const serviceClient = z.looseObject({
  clientId: z.string().regex(/^[a-z][a-z0-9]{1,29}-service$/),
  serviceAccountsEnabled: z.literal(true),
  publicClient: z.literal(false),
  standardFlowEnabled: z.literal(false),
  implicitFlowEnabled: z.literal(false),
  directAccessGrantsEnabled: z.literal(false),
  // Written out, so that `kcadm update` also turns them off in an existing realm.
  attributes: z.looseObject({
    'oauth2.device.authorization.grant.enabled': z.literal('false'),
    'oidc.ciba.grant.enabled': z.literal('false'),
    'standard.token.exchange.enabled': z.literal('false').optional(),
  }),
  secret: z.string().regex(/^\$\{[A-Z][A-Z0-9_]*\}$/),
});

/**
 * The realm's clients with a service account. Each must allow only the client credentials grant
 * and take its secret from a placeholder: anything else fails here, before Keycloak sees it.
 */
export function readServiceClients(realm: unknown): ServiceClient[] {
  const clients = z.object({ clients: z.array(z.unknown()) }).parse(realm).clients;
  return clients
    .filter(
      (client) =>
        typeof client === 'object' &&
        client !== null &&
        'serviceAccountsEnabled' in client &&
        client.serviceAccountsEnabled === true,
    )
    .map((client) => {
      const parsed = serviceClient.parse(client);
      return {
        clientId: parsed.clientId,
        secretKey: parsed.secret.slice(2, -1),
        representation: parsed,
      };
    });
}

/**
 * The client's representation with its secret from .env: for stdin only, never an argument or a
 * log. Throws, naming the key but not a value, when .env lacks it.
 */
export function serviceClientInput(
  client: ServiceClient,
  dotenv: Readonly<Record<string, string>>,
): string {
  const secret = dotenv[client.secretKey] ?? '';
  if (secret === '') {
    throw new Error(`.env lacks ${client.secretKey}. Run \`pnpm env:init\` first.`);
  }
  return JSON.stringify({ ...client.representation, secret });
}

/**
 * Creates the client ($2) from the JSON on stdin, or updates it (its secret included) when it
 * exists. Keycloak makes the client's service account when it creates the client. An update sets
 * the client's own fields and secret; whether it also changes the protocol mappers of an existing
 * client is unverified, so a mapper change may still need `pnpm infra:reset --yes`.
 */
export const APPLY_SERVICE_CLIENT_SCRIPT = kcadmScript(
  [
    'id=$(/opt/keycloak/bin/kcadm.sh get clients -r "$1" --config "$cfg" -q clientId="$2" --fields id --format csv --noquotes)',
    'if [ -z "$id" ]; then',
    '  /opt/keycloak/bin/kcadm.sh create clients -r "$1" --config "$cfg" -f - >/dev/null',
    'else',
    '  /opt/keycloak/bin/kcadm.sh update "clients/$id" -r "$1" --config "$cfg" -f -',
    'fi',
  ].join('\n'),
);

/**
 * The realm file's service clients, applied to the running realm with their secrets from .env:
 * the import skips a realm that exists, so a realm imported before a new client would never get
 * it. Idempotent. Returns the exit status.
 */
export function applyServiceClients(
  context: ComposeContext,
  dotenv: Readonly<Record<string, string>>,
  realmName = context.config.name,
): number {
  const realm: unknown = JSON.parse(
    readFileSync(realmFile(context.root, context.config.name), 'utf8'),
  );
  for (const client of readServiceClients(realm)) {
    const status =
      runKcadm(context, APPLY_SERVICE_CLIENT_SCRIPT, realmName, {
        input: serviceClientInput(client, dotenv),
        args: [client.clientId],
      }).status ?? 1;
    if (status !== 0) return status;
  }
  return 0;
}

const profileComponent = z.object({
  components: z.object({
    'org.keycloak.userprofile.UserProfileProvider': z.tuple([
      z.looseObject({
        config: z.object({ 'kc.user.profile.config': z.tuple([z.string()]) }),
      }),
    ]),
  }),
});

const userProfile = z.looseObject({
  attributes: z.array(
    z.looseObject({
      name: z.string(),
      permissions: z.object({ view: z.array(z.string()), edit: z.array(z.string()) }),
    }),
  ),
});

/**
 * The realm's user profile (docs/adr/0050): which attributes a user has, and who may change them.
 * The realm file holds it as Keycloak exports it, JSON in a string. Fails when a user could change
 * their own email address or username: the app says that they cannot.
 */
export function readUserProfile(realm: unknown): Readonly<Record<string, unknown>> {
  const [component] =
    profileComponent.parse(realm).components['org.keycloak.userprofile.UserProfileProvider'];
  const [text] = component.config['kc.user.profile.config'];
  const profile = userProfile.parse(JSON.parse(text) as unknown);
  for (const name of ['email', 'username']) {
    const attribute = profile.attributes.find((each) => each.name === name);
    if (attribute === undefined || attribute.permissions.edit.includes('user')) {
      throw new Error(`The user profile must let only administrators change the ${name}.`);
    }
  }
  return profile;
}

/** Replaces the realm's user profile with the JSON on stdin. */
export const APPLY_USER_PROFILE_SCRIPT = kcadmScript(
  '/opt/keycloak/bin/kcadm.sh update users/profile -r "$1" --config "$cfg" -f - >/dev/null',
);

/** A name that is one word of a command line and no option. */
const NAME = /^[a-z][a-z0-9-]{0,62}$/;

const realmUsers = z.object({
  users: z.array(
    z.looseObject({
      username: z.string().regex(NAME),
      clientRoles: z.record(z.string().regex(NAME), z.array(z.string().regex(NAME))).default({}),
    }),
  ),
});

/** A role of the client `client` that a user of the realm file has. */
export interface UserRole {
  readonly username: string;
  readonly client: string;
  readonly role: string;
}

/**
 * The client roles of the realm file's users: of the local users, and of the service accounts
 * (`service-account-<client>`) of the services' own clients.
 */
export function readUserRoles(realm: unknown): readonly UserRole[] {
  return realmUsers
    .parse(realm)
    .users.flatMap(({ username, clientRoles }) =>
      Object.entries(clientRoles).flatMap(([client, roles]) =>
        roles.map((role) => ({ username, client, role })),
      ),
    );
}

/**
 * Gives the user $2 the role $4 of the client $3; again changes nothing. A local user who was deleted
 * is left out; a missing service account fails, as its service would not work.
 */
export const APPLY_USER_ROLE_SCRIPT = kcadmScript(
  [
    'found=$(/opt/keycloak/bin/kcadm.sh get users -r "$1" --config "$cfg" -q username="$2" -q exact=true --fields id --format csv --noquotes)',
    'if [ -n "$found" ]; then',
    '  /opt/keycloak/bin/kcadm.sh add-roles -r "$1" --config "$cfg" --uusername "$2" --cclientid "$3" --rolename "$4"',
    'elif [[ "$2" == service-account-* ]]; then',
    '  echo "The realm has no $2." >&2',
    '  exit 1',
    'fi',
  ].join('\n'),
);

/**
 * What the account settings need of the realm (docs/adr/0050), applied to the running one: the user
 * profile, and the client roles of the realm file's users. The local users need the `account` roles
 * to read and change their own account (Keycloak gives them to every user made in a realm, but not
 * to imported ones); a service account needs what its service does at Keycloak. After
 * applyServiceClients, which makes those accounts. Idempotent. Returns the exit status.
 */
export function applyRealmAccounts(
  context: ComposeContext,
  realmName = context.config.name,
): number {
  const realm: unknown = JSON.parse(
    readFileSync(realmFile(context.root, context.config.name), 'utf8'),
  );
  const status =
    runKcadm(context, APPLY_USER_PROFILE_SCRIPT, realmName, {
      input: JSON.stringify(readUserProfile(realm)),
    }).status ?? 1;
  if (status !== 0) return status;
  for (const { username, client, role } of readUserRoles(realm)) {
    const given =
      runKcadm(context, APPLY_USER_ROLE_SCRIPT, realmName, { args: [username, client, role] })
        .status ?? 1;
    if (given !== 0) return given;
  }
  return 0;
}

/**
 * The mail server Keycloak sends through, applied to the running realm: the provider the
 * notification service uses too (docs/adr/0048). Not in the realm file, because it depends on
 * .env. Idempotent; changes no other setting. The key goes through stdin. Returns the exit status.
 */
export function applyRealmEmail(
  context: ComposeContext,
  dotenv: Readonly<Record<string, string>>,
  realmName = context.config.name,
): number {
  const smtpServer = realmSmtpServer(localEmailProvider(dotenv), context.config.displayName);
  return (
    runKcadm(context, APPLY_REALM_LOOK_SCRIPT, realmName, { input: JSON.stringify({ smtpServer }) })
      .status ?? 1
  );
}

/**
 * The realm file's themes and languages, applied to the running realm: the import skips a
 * realm that exists already. Idempotent; changes no other setting. Returns the exit status.
 */
export function applyRealmLook(context: ComposeContext, realmName = context.config.name): number {
  const look = readRealmLookFile(context.root, context.config.name);
  return (
    runKcadm(context, APPLY_REALM_LOOK_SCRIPT, realmName, { input: JSON.stringify(look) }).status ??
    1
  );
}
