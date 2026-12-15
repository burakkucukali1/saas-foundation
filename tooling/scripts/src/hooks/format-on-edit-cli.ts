// Claude Code PostToolUse hook entry (Edit|Write|MultiEdit). The tool already ran, so this never blocks it;
// remaining lint problems are returned to Claude as `decision: "block"` with a reason.
import { getString, isRecord, projectDir, readStdinJson } from './hook-io.ts';
import { formatAndLint } from './format-on-edit.ts';

const input = await readStdinJson();
const filePath = getString(isRecord(input) ? input['tool_input'] : undefined, 'file_path');

if (filePath !== undefined) {
  const result = formatAndLint(filePath, projectDir());
  if (result.lintProblems !== undefined) {
    const reason = `ESLint still reports problems in ${filePath} after --fix:\n${result.lintProblems.slice(0, 4000)}`;
    process.stdout.write(JSON.stringify({ decision: 'block', reason }));
  }
}
