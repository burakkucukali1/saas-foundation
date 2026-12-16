// Next.js calls register() once per server instance, before it handles requests. Telemetry runs in
// the Node.js runtime only: the OpenTelemetry Node SDK does not run on the edge runtime.
export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] === 'nodejs') await import('./instrumentation.node.ts');
}
