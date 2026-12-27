// Run by `pnpm sentry:check` (tooling/scripts/src/web/sentry-check-cli.ts), which passes the env
// file's SENTRY_* values. Prints only the result: sent, off, or the kind of failure.
import { sendCheckEvent } from './check.ts';

const result = await sendCheckEvent(process.env);
console.log(result === 'off' ? 'off: SENTRY_DSN is not set' : result);
process.exitCode = result === 'sent' ? 0 : 1;
