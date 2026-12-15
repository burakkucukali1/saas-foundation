// `pnpm check:workflows`
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../project/repo-root.ts';
import { checkWorkflow } from './check-workflows.ts';

const dir = path.join(repoRoot, '.github', 'workflows');
const files = existsSync(dir) ? readdirSync(dir).filter((file) => /\.ya?ml$/.test(file)) : [];
const problems = files.flatMap((file) =>
  checkWorkflow(file, readFileSync(path.join(dir, file), 'utf8')),
);

if (problems.length > 0) {
  console.error(`check:workflows found ${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log(`check:workflows OK (${files.length} workflow file(s))`);
}
