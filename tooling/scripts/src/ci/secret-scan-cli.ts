// `pnpm secrets:scan`     scans the repository (git history when .git exists) with gitleaks in Docker.
// `pnpm secrets:selftest` proves the scanner detects the planted fake secret in the test fixture.
// The same pinned image is used locally and in CI.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../project/repo-root.ts';

const GITLEAKS_IMAGE =
  'ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f';

const FIXTURE_DIR = path.join(repoRoot, 'tooling', 'scripts', 'test', 'fixtures', 'secret-scan');

function gitleaks(mount: string, args: readonly string[]): number {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      // The mounted repository is owned by another uid inside the container; allow git to read it.
      '-e',
      'GIT_CONFIG_COUNT=1',
      '-e',
      'GIT_CONFIG_KEY_0=safe.directory',
      '-e',
      'GIT_CONFIG_VALUE_0=*',
      '-v',
      `${mount}:/scan:ro`,
      GITLEAKS_IMAGE,
      ...args,
    ],
    { stdio: 'inherit' },
  );
  if (result.error !== undefined) throw new Error(`Could not run docker: ${result.error.message}`);
  return result.status ?? 1;
}

const mode = process.argv[2];
if (mode === 'scan') {
  const source = existsSync(path.join(repoRoot, '.git')) ? 'git' : 'dir';
  const status = gitleaks(repoRoot, [
    source,
    '/scan',
    '--config',
    '/scan/.gitleaks.toml',
    '--redact',
    '--no-banner',
    '--exit-code',
    '1',
  ]);
  if (status !== 0) {
    console.error('secrets:scan FAILED: gitleaks reported findings (see above) or could not run.');
    process.exitCode = 1;
  } else {
    console.log('secrets:scan OK');
  }
} else if (mode === 'selftest') {
  // Default rules, no allowlist: the planted fake secret must be found (exit 1).
  const status = gitleaks(FIXTURE_DIR, [
    'dir',
    '/scan',
    '--redact',
    '--no-banner',
    '--exit-code',
    '1',
  ]);
  if (status === 1) {
    console.log('secrets:selftest OK (planted fake secret detected)');
  } else {
    console.error(`secrets:selftest FAILED: expected gitleaks exit code 1, got ${status}`);
    process.exitCode = 1;
  }
} else {
  console.error('Usage: secret-scan-cli.ts scan|selftest');
  process.exitCode = 1;
}
