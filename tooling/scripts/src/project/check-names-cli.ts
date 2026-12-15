// `pnpm check:names`: fails when package names disagree with project.config.json.
import { checkNames } from './check-names.ts';
import { repoRoot } from './repo-root.ts';

const problems = checkNames(repoRoot);
if (problems.length > 0) {
  console.error(`check:names found ${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('check:names OK');
}
