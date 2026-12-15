// `pnpm check:workflows`: GitHub Actions pinned by commit SHA, Docker images by digest, in workflows
// and in every Dockerfile of the repository (the service template's included).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../project/repo-root.ts';
import { checkDockerfile, checkWorkflow } from './check-workflows.ts';

const SKIP_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  '.turbo',
  '.tmp',
  'coverage',
]);

function dockerfiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : dockerfiles(full);
    return /^Dockerfile(\..+)?$/.test(entry.name) ? [full] : [];
  });
}

const dir = path.join(repoRoot, '.github', 'workflows');
const files = existsSync(dir) ? readdirSync(dir).filter((file) => /\.ya?ml$/.test(file)) : [];
const images = dockerfiles(repoRoot);
const problems = [
  ...files.flatMap((file) => checkWorkflow(file, readFileSync(path.join(dir, file), 'utf8'))),
  ...images.flatMap((file) =>
    checkDockerfile(path.relative(repoRoot, file), readFileSync(file, 'utf8')),
  ),
];

if (problems.length > 0) {
  console.error(`check:workflows found ${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log(
    `check:workflows OK (${String(files.length)} workflow file(s), ${String(images.length)} Dockerfile(s))`,
  );
}
