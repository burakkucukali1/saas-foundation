// Preload for services: node --import @workspace/telemetry/register src/main.ts
// It also starts error reporting (@workspace/error-reporting), which loads none of those modules.
// It must run before the service imports express, pg or pino, so their modules can be patched.
// Nothing imported from here may load them either (telemetry.test.ts fails if pino is loaded early).
// The synchronous loader hook (module.registerHooks, Node >= 26) lets the instrumentations patch
// modules loaded through ESM `import`; only the instrumented packages are intercepted.
import { register } from 'import-in-the-middle/register-hooks.mjs';
import { startErrorReporting } from '@workspace/error-reporting/node';
import { INSTRUMENTED_MODULES, startTelemetry } from './telemetry.ts';

register({ include: [...INSTRUMENTED_MODULES] });
startTelemetry();
// Errors to Sentry, only when SENTRY_DSN is set (docs/adr/0027); named like the service's telemetry.
startErrorReporting(process.env['OTEL_SERVICE_NAME'] ?? 'service');
