import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyPath, evaluate, tokenize } from '../src/hooks/protect-files.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'hooks', 'protect-files-cli.ts');

function runHook(input: unknown): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [CLI], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout: 15_000,
  });
  return { status: result.status, stderr: result.stderr };
}

describe('classifyPath', () => {
  it.each([
    '.env',
    '/repo/.env.local',
    'C:\\repo\\services\\x\\.env.production',
    '.env*',
    'certs/server.pem',
    'tls/private.key',
    'home/user/.ssh/id_ed25519',
    'infra/secrets/db-password.txt',
    '.pgpass',
  ])('protects %s', (file) => {
    expect(classifyPath(file)).toBeDefined();
  });

  it.each([
    '.env.example',
    'src/environment.ts',
    'README.md',
    'keys.ts',
    'id_ed25519.pub',
    'docs/env.md',
  ])('allows %s', (file) => {
    expect(classifyPath(file)).toBeUndefined();
  });
});

describe('evaluate', () => {
  it('blocks Write to .env', () => {
    expect(
      evaluate({ tool_name: 'Write', tool_input: { file_path: '/repo/.env', content: 'x' } })
        .blocked,
    ).toBe(true);
  });

  it('blocks Read of a nested .env.local on Windows paths', () => {
    const input = {
      tool_name: 'Read',
      tool_input: { file_path: 'C:\\repo\\apps\\web\\.env.local' },
    };
    expect(evaluate(input).blocked).toBe(true);
  });

  it('blocks Glob patterns targeting env files', () => {
    expect(evaluate({ tool_name: 'Glob', tool_input: { pattern: '**/.env*' } }).blocked).toBe(true);
  });

  it('allows editing .env.example', () => {
    expect(
      evaluate({ tool_name: 'Edit', tool_input: { file_path: '/repo/.env.example' } }).blocked,
    ).toBe(false);
  });

  it('does not inspect Write content', () => {
    const input = {
      tool_name: 'Write',
      tool_input: { file_path: '/repo/README.md', content: 'cp .env.example .env' },
    };
    expect(evaluate(input).blocked).toBe(false);
  });

  it.each([
    'cat .env',
    'type apps\\web\\.env.local',
    'grep -r TOKEN --include=.env* .',
    'less "./certs/a.pem"',
  ])('blocks Bash: %s', (command) => {
    expect(evaluate({ tool_name: 'Bash', tool_input: { command } }).blocked).toBe(true);
  });

  it.each(['cat .env.example', 'pnpm verify', 'git status'])('allows Bash: %s', (command) => {
    expect(evaluate({ tool_name: 'Bash', tool_input: { command } }).blocked).toBe(false);
  });
});

describe('tokenize', () => {
  it('splits on shell separators and quotes', () => {
    expect(tokenize(`cat "a b"|grep x>out;echo 'y'`)).toEqual([
      'cat',
      'a',
      'b',
      'grep',
      'x',
      'out',
      'echo',
      'y',
    ]);
  });
});

describe('protect-files hook (CLI)', () => {
  it('exits 2 and explains why when Claude tries to write .env', () => {
    const result = runHook({
      tool_name: 'Write',
      tool_input: { file_path: '/repo/.env', content: 'A=1' },
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Blocked by protect-files hook');
  });

  it('exits 0 for an ordinary file', () => {
    expect(
      runHook({ tool_name: 'Write', tool_input: { file_path: '/repo/src/a.ts' } }).status,
    ).toBe(0);
  });

  it('fails closed on malformed input', () => {
    const result = spawnSync(process.execPath, [CLI], {
      input: '{not json',
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect(result.status).toBe(2);
  });
});
