// Claude Code Stop hook entry. Prints `decision: "block"` JSON (exit 0) when verification fails.
import { spawnSync } from 'node:child_process';
import { getBoolean, projectDir, readStdinJson } from './hook-io.ts';
import { blockDecision, planStop } from './verify-on-stop.ts';

const input = await readStdinJson();
const cwd = projectDir();
const status = spawnSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
const plan = planStop({
  stopHookActive: getBoolean(input, 'stop_hook_active'),
  hasChanges: status.status === 0 && status.stdout.trim() !== '',
});

if (plan.kind === 'verify') {
  const verify = spawnSync('pnpm verify', {
    cwd,
    shell: true,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (verify.status !== 0) {
    process.stdout.write(JSON.stringify(blockDecision(`${verify.stdout}\n${verify.stderr}`)));
  }
}
