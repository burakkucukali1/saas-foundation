// Service template: tooling/service-template rendered into services/<name> or examples/<name>.
// Node built-ins only. The template is not a workspace package (its manifest is package.json.template),
// so it is checked through its rendering in examples/sample: `pnpm check:template` keeps the two equal,
// and the sample's lint, typecheck, unit, integration and image tests then cover the template.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const TEMPLATE_DIR = 'tooling/service-template';
export const SAMPLE = { name: 'sample', location: 'examples' } as const;

export const LOCATIONS = ['services', 'examples'] as const;
export type ServiceLocation = (typeof LOCATIONS)[number];

export interface ServiceVariables {
  /** Lowercase letters and digits: also the database name and the role prefix (`<name>_app`). */
  readonly name: string;
  readonly location: ServiceLocation;
  /** The package version: every workspace package has the same one (docs/adr/0018). Default 0.0.0. */
  readonly version?: string;
}

/**
 * A semantic version: `1.2.3` or `1.2.3-rc.1`, without leading zeros. The one pattern for package
 * versions, release tags and image tags (docs/adr/0018); here because this module uses Node built-ins
 * only.
 */
export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Written by `pnpm changeset version` into every package; not part of the template. */
const CHANGESETS_FILES: ReadonlySet<string> = new Set(['CHANGELOG.md']);

/**
 * The workspace's version, which Changesets keeps the same for every package (`fixed`). Read from
 * this script's own package, which every copy has.
 */
export function workspaceVersion(root: string): string {
  const manifest = JSON.parse(
    readFileSync(path.join(root, 'tooling', 'scripts', 'package.json'), 'utf8'),
  ) as unknown;
  const version =
    typeof manifest === 'object' && manifest !== null && 'version' in manifest
      ? manifest.version
      : undefined;
  if (typeof version !== 'string' || !SEMVER.test(version)) {
    throw new Error(`tooling/scripts/package.json has no valid version: ${String(version)}`);
  }
  return version;
}

/** Same rule as EXTRA_SERVICES in infra/postgres/init/10-service-databases.sh. */
const SERVICE_NAME = /^[a-z][a-z0-9]{1,29}$/;
/** Names of the workspace packages and folders that a service must not shadow. */
const RESERVED: ReadonlySet<string> = new Set([
  'config',
  'db',
  'http',
  'logger',
  'telemetry',
  'testing',
  // More shared packages, whose names a service's workspace package would shadow.
  'auth',
  'authz',
  'contracts',
  'messaging',
  'tenancy',
  // RabbitMQ's built-in user and the local administrator (see infra/rabbitmq/provision.sh).
  'guest',
  'admin',
  // PostgreSQL's own databases and role prefix, and Keycloak's database (see the provisioning script).
  'postgres',
  'template0',
  'template1',
  'pg',
  'keycloak',
  'template',
  // The operator's Keycloak client is `operator-service` (docs/adr/0038): a service of that name
  // would share its client, and its tokens would pass as the operator's.
  'operator',
  // Clients of the notification and tenancy services, in the same way (docs/adr/0052, 0069).
  'notifier',
  'directory',
]);
const TEMPLATE_SUFFIX = '.template';
const SKIP_DIRS: ReadonlySet<string> = new Set(['node_modules', '.turbo', '.tmp', 'coverage']);

export function validateServiceName(name: string): void {
  if (!SERVICE_NAME.test(name)) {
    throw new Error(
      `Service name must be 2-30 lowercase letters and digits, starting with a letter (got "${name}")`,
    );
  }
  if (RESERVED.has(name)) throw new Error(`"${name}" is reserved`);
}

/** Files of a directory as posix-style relative paths, without dependency or build folders. */
export function listTree(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        files.push(path.relative(root, path.join(dir, entry.name)).split(path.sep).join('/'));
      }
    }
  };
  walk(root);
  return files.sort();
}

function substitute(text: string, variables: ServiceVariables): string {
  return text
    .replaceAll('__location__', variables.location)
    .replaceAll('__name__', variables.name)
    .replaceAll('__version__', variables.version ?? '0.0.0');
}

/** The template rendered in memory: relative target path -> content. */
export function renderTemplate(
  templateDir: string,
  variables: ServiceVariables,
): Map<string, string> {
  validateServiceName(variables.name);
  const rendered = new Map<string, string>();
  for (const relative of listTree(templateDir)) {
    const target = substitute(
      relative.endsWith(TEMPLATE_SUFFIX) ? relative.slice(0, -TEMPLATE_SUFFIX.length) : relative,
      variables,
    );
    const content = readFileSync(path.join(templateDir, relative), 'utf8');
    rendered.set(target, substitute(content, variables));
  }
  return rendered;
}

/** Writes a new service. Refuses to overwrite an existing folder. Returns the folder (relative). */
export function generateService(root: string, variables: ServiceVariables): string {
  const relativeDir = `${variables.location}/${variables.name}`;
  const targetDir = path.join(root, relativeDir);
  // Both locations share one namespace: package name, database and roles derive from the name.
  for (const location of LOCATIONS) {
    const existing = `${location}/${variables.name}`;
    if (existsSync(path.join(root, existing))) throw new Error(`${existing} already exists`);
  }
  const rendered = renderTemplate(path.join(root, TEMPLATE_DIR), variables);
  for (const [relative, content] of rendered) {
    const file = path.join(targetDir, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return relativeDir;
}

/**
 * Differences between the template rendered with `variables` and an existing service folder: files
 * missing on either side or with different content. Empty when they are equal.
 */
export function templateDrift(root: string, variables: ServiceVariables): string[] {
  const rendered = renderTemplate(path.join(root, TEMPLATE_DIR), variables);
  const serviceDir = path.join(root, variables.location, variables.name);
  const actual = new Set(listTree(serviceDir).filter((file) => !CHANGESETS_FILES.has(file)));
  const problems: string[] = [];
  for (const [relative, content] of rendered) {
    if (!actual.has(relative)) problems.push(`missing in the service: ${relative}`);
    else if (readFileSync(path.join(serviceDir, relative), 'utf8') !== content) {
      problems.push(`differs from the template: ${relative}`);
    }
    actual.delete(relative);
  }
  for (const relative of actual) problems.push(`not in the template: ${relative}`);
  return problems;
}
