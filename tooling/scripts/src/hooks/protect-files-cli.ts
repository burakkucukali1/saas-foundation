// Claude Code PreToolUse hook entry. Exit 2 blocks the tool call; stderr is shown to Claude.
// Fails closed: unreadable input blocks the call.
import { readStdinJson } from './hook-io.ts';
import { evaluate } from './protect-files.ts';

try {
  const verdict = evaluate(await readStdinJson());
  if (verdict.blocked) {
    process.stderr.write(
      `Blocked by protect-files hook: ${verdict.reason ?? 'protected file'}. ` +
        'Claude never reads or writes secrets; ask the user to handle this file.\n',
    );
    process.exitCode = 2;
  }
} catch (error) {
  process.stderr.write(`protect-files hook could not evaluate the tool call: ${String(error)}\n`);
  process.exitCode = 2;
}
