// Arguments of `pnpm infra:logs [--full] [service ...]`. Node built-ins only.

/** Lines per container without `--full`: enough for a glance, short enough for a CI log. */
export const DEFAULT_LOG_TAIL = '200';

const SERVICE_NAME = /^[a-z][a-z0-9-]{0,62}$/;

/**
 * The `docker compose` arguments for the given CLI arguments: the last 200 lines of every container
 * by default; `--full` prints every line; service names restrict the output to those containers.
 * Throws on anything else, so no option reaches Compose unchecked.
 */
export function logsArgs(args: readonly string[]): string[] {
  const full = args.includes('--full');
  const services = args.filter((arg) => arg !== '--full');
  const invalid = services.filter((service) => !SERVICE_NAME.test(service));
  if (invalid.length > 0) {
    throw new Error(`Not a service name: ${invalid.join(', ')}`);
  }
  return [
    'logs',
    '--no-color',
    '--timestamps',
    ...(full ? [] : ['--tail', DEFAULT_LOG_TAIL]),
    ...services,
  ];
}
