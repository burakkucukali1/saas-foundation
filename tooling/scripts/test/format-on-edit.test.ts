import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isInside, nearestPackageDir } from '../src/hooks/format-on-edit.ts';

const PACKAGE_DIR = path.join(import.meta.dirname, '..');
const REPO_ROOT = path.join(PACKAGE_DIR, '..', '..');
const CLI = path.join(PACKAGE_DIR, 'src', 'hooks', 'format-on-edit-cli.ts');
// Inside the package so the repo's Prettier and ESLint configs apply; `.tmp/` is gitignored.
const TMP = path.join(PACKAGE_DIR, '.tmp', 'format-on-edit');

function runHook(filePath: string): { status: number | null; stdout: string } {
  const result = spawnSync(process.execPath, [CLI], {
    input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: filePath } }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: REPO_ROOT },
    // A hung child is ended before the test's 30 s.
    timeout: 25_000,
  });
  return { status: result.status, stdout: result.stdout };
}

beforeAll(() => {
  mkdirSync(TMP, { recursive: true });
});
afterAll(() => {
  rmSync(path.join(PACKAGE_DIR, '.tmp'), { recursive: true, force: true });
});

describe('format-on-edit helpers', () => {
  it('isInside detects containment', () => {
    expect(isInside(path.join(REPO_ROOT, 'a', 'b.ts'), REPO_ROOT)).toBe(true);
    expect(isInside(path.join(REPO_ROOT, '..', 'other.ts'), REPO_ROOT)).toBe(false);
  });

  it('nearestPackageDir finds the owning package', () => {
    expect(nearestPackageDir(path.join(TMP, 'x.ts'), REPO_ROOT)).toBe(PACKAGE_DIR);
  });
});

// Each test starts Node, Prettier and ESLint with type information in a child process: several
// seconds on CI runners, more than Vitest's 5 s default.
describe('format-on-edit hook (CLI)', { timeout: 30_000 }, () => {
  it('formats an edited file with Prettier', () => {
    const file = path.join(TMP, 'unformatted.json');
    writeFileSync(file, '{"b":1,   "a":[1,2,3]}');
    expect(runHook(file).status).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe('{ "b": 1, "a": [1, 2, 3] }\n');
  });

  it('returns remaining ESLint problems to Claude as decision "block"', () => {
    const file = path.join(TMP, 'lint-error.js');
    writeFileSync(file, 'export function f(a, b) {\n  return a == b;\n}\n');
    const result = runHook(file);
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout) as { decision: string; reason: string };
    expect(output.decision).toBe('block');
    expect(output.reason).toContain('eqeqeq');
  });

  it('ignores files outside the project', () => {
    const result = runHook(path.join(REPO_ROOT, '..', 'not-in-project.ts'));
    expect(result).toEqual({ status: 0, stdout: '' });
  });
});
