// Preload for services: node --import @workspace/telemetry/register src/main.ts
// It must run before the service imports express, pg or pino, so their modules can be patched.
// Nothing imported from here may load them either (telemetry.test.ts fails if pino is loaded early).
// The synchronous loader hook (module.registerHooks, Node >= 26) lets the instrumentations patch
// modules loaded through ESM `import`; only the instrumented packages are intercepted.
import { register } from 'import-in-the-middle/register-hooks.mjs';
import { INSTRUMENTED_MODULES, startTelemetry } from './telemetry.ts';

register({ include: [...INSTRUMENTED_MODULES] });
startTelemetry();
