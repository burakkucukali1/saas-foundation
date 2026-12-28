// Host ports of the local infrastructure: portBase (project.config.json) plus a fixed offset per endpoint.
// Two product copies with different port bases can run side by side. Node built-ins only.

export const PORT_OFFSETS = {
  /** The web app (apps/web), not a container; Keycloak's redirect URIs use it. */
  WEB_PORT: 0,
  MAILPIT_SMTP_PORT: 25,
  MAILPIT_UI_PORT: 26,
  KEYCLOAK_PORT: 80,
  GRAFANA_PORT: 300,
  OTEL_GRPC_PORT: 317,
  OTEL_HTTP_PORT: 318,
  REDIS_PORT: 379,
  POSTGRES_PORT: 432,
  RABBITMQ_AMQP_PORT: 672,
  RABBITMQ_MANAGEMENT_PORT: 673,
  /**
   * The tenancy, access, entitlement, audit, notification and billing services, run as local
   * processes for the web app (tooling/scripts/src/web).
   */
  TENANCY_PORT: 400,
  ACCESS_PORT: 401,
  ENTITLEMENT_PORT: 403,
  AUDIT_PORT: 404,
  NOTIFICATION_PORT: 405,
  BILLING_PORT: 406,
  // >>> sample: `pnpm project:remove-sample` deletes this block
  /** The sample service (examples/sample), run the same way (docs/adr/0017). */
  SAMPLE_PORT: 402,
  // <<< sample
} as const;

export type PortName = keyof typeof PORT_OFFSETS;

/** Ports of processes that run outside Compose, on this machine. */
export const HOST_PROCESS_PORTS: readonly PortName[] = [
  'WEB_PORT',
  'TENANCY_PORT',
  'ACCESS_PORT',
  'ENTITLEMENT_PORT',
  'AUDIT_PORT',
  'NOTIFICATION_PORT',
  'BILLING_PORT',
  // >>> sample: `pnpm project:remove-sample` deletes this block
  'SAMPLE_PORT',
  // <<< sample
];
export type InfraPorts = Readonly<Record<PortName, number>>;

export const MIN_PORT_BASE = 1024;
export const MAX_PORT_BASE = 65535 - Math.max(...Object.values(PORT_OFFSETS));

export function isValidPortBase(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_PORT_BASE &&
    value <= MAX_PORT_BASE
  );
}

export function infraPorts(portBase: number): InfraPorts {
  if (!isValidPortBase(portBase)) {
    throw new Error(`portBase must be an integer from ${MIN_PORT_BASE} to ${MAX_PORT_BASE}`);
  }
  const entries = Object.entries(PORT_OFFSETS).map(([name, offset]) => [name, portBase + offset]);
  return Object.fromEntries(entries) as InfraPorts;
}
