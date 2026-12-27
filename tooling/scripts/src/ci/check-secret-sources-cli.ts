// `pnpm check:secret-sources`: no secret outside the generated .env and GitHub's secrets
// (docs/adr/0018). Reads .env.example, the Compose files in infra/, the workflows and the list of tracked
// files; never the .env itself.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../project/repo-root.ts';
import {
  checkCompose,
  checkEnvExample,
  checkTrackedFiles,
  checkWorkflowSecrets,
} from './secret-sources.ts';

const problems: string[] = [];
const notes: string[] = [];

const read = (relative: string): string => readFileSync(path.join(repoRoot, relative), 'utf8');

problems.push(...checkEnvExample('.env.example', read('.env.example')));
for (const file of ['compose.yaml', 'compose.grafana-cloud.yaml']) {
  problems.push(...checkCompose(`infra/${file}`, read(path.join('infra', file))));
}

const workflows = path.join(repoRoot, '.github', 'workflows');
for (const file of existsSync(workflows) ? readdirSync(workflows) : []) {
  if (/\.ya?ml$/.test(file)) {
    problems.push(...checkWorkflowSecrets(file, read(path.join('.github', 'workflows', file))));
  }
}

if (existsSync(path.join(repoRoot, '.git'))) {
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  problems.push(...checkTrackedFiles(listed.stdout.split('\0').filter((file) => file !== '')));
} else {
  notes.push('no git repository: tracked files not checked');
}

if (problems.length > 0) {
  console.error(
    `check:secret-sources found ${String(problems.length)} problem(s):\n- ${problems.join('\n- ')}`,
  );
  process.exitCode = 1;
} else {
  console.log(`check:secret-sources OK${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`);
}
