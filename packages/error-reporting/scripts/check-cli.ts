// Run by `pnpm sentry:check` (tooling/scripts/src/web/sentry-check-cli.ts), which passes the env
// file's SENTRY_* values. Prints only the result: sent, off, or the kind of failure, never a value
// of the environment. An optional argument is the time to wait for Sentry, in milliseconds.
import { sendCheckEvent } from './check.ts';

const timeoutArgument = Number(process.argv[2]);
const timeoutMs =
  Number.isInteger(timeoutArgument) && timeoutArgument > 0 ? timeoutArgument : undefined;
try {
  const result = await sendCheckEvent(process.env, timeoutMs);
  console.log(result === 'off' ? 'off: SENTRY_DSN is not set' : result);
  process.exitCode = result === 'sent' ? 0 : 1;
} catch (error) {
  // A setting that does not parse (config.ts): its class only, the message is not needed here.
  console.log(
    `failed: ${error instanceof Error ? error.name : 'unknown error'} (check the SENTRY_* settings)`,
  );
  process.exitCode = 1;
}
// A request Sentry never answered keeps the process alive after a timeout; end it shortly after
// the result is out. Unreferenced, so it never delays a process that has nothing left to do.
setTimeout(() => process.exit(), 500).unref();
