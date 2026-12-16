import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

// Reads a service of infra/compose.yaml, so that test containers use the same image digest, command
// and configuration as the local infrastructure.

const COMPOSE_FILE = 'infra/compose.yaml';
const PROJECT_CONFIG = 'project.config.json';

const serviceSchema = z.object({
  image: z.string().regex(/@sha256:[0-9a-f]{64}$/, 'must be pinned by digest'),
  command: z.array(z.string()).optional(),
  environment: z.record(z.string(), z.string()).default({}),
});

export type ComposeService = z.infer<typeof serviceSchema>;

export function readComposeService(root: string, name: string): ComposeService {
  const document: unknown = parse(readFileSync(path.join(root, COMPOSE_FILE), 'utf8'), {
    merge: true,
  });
  const services = z.object({ services: z.record(z.string(), z.unknown()) }).parse(document);
  const result = serviceSchema.safeParse(services.services[name]);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`${COMPOSE_FILE} has no usable ${name} service: ${problems.join('; ')}`);
  }
  return result.data;
}

/** The product name from project.config.json: the realm, and the prefix of Redis keys. */
export function readProjectName(root: string): string {
  const config = z
    .object({ name: z.string().min(1) })
    .parse(JSON.parse(readFileSync(path.join(root, PROJECT_CONFIG), 'utf8')));
  return config.name;
}

/** Compose writes `$$` for a literal `$`; a container started without Compose needs the `$`. */
export function unescapeCompose(text: string): string {
  return text.replaceAll('$$', '$');
}

/**
 * The services a compose service's environment adds through EXTRA_SERVICES (the sample's block,
 * docs/adr/0017). The test containers pass them on with their own extras, so the services that
 * infra/ provisions locally are provisioned in tests too.
 */
export function composeExtraServices(environment: Readonly<Record<string, string>>): string[] {
  const value = environment['EXTRA_SERVICES'] ?? '';
  const names = value.trim() === '' ? [] : value.trim().split(/\s+/);
  const invalid = names.filter((name) => !/^[a-z][a-z0-9]{1,29}$/.test(name));
  if (invalid.length > 0)
    throw new Error(`Invalid EXTRA_SERVICES in compose: ${invalid.join(', ')}`);
  return names;
}
