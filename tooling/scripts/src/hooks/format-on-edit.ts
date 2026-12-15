// PostToolUse helper: formats an edited file with Prettier and lints it with ESLint --fix.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const PRETTIER_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.yml',
  '.yaml',
  '.css',
]);
const ESLINT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

export interface FormatResult {
  readonly formatted: boolean;
  readonly lintProblems?: string;
}

export function isInside(child: string, parent: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Closest directory containing package.json, searching upward from the file but not above `root`. */
export function nearestPackageDir(filePath: string, root: string): string | undefined {
  let dir = path.dirname(path.resolve(filePath));
  const top = path.resolve(root);
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    if (dir === top) return undefined;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Resolves the JS entry of a package binary as installed for `fromDir`, or undefined if not installed. */
export function resolveBin(fromDir: string, pkg: string, bin: string): string | undefined {
  try {
    const require = createRequire(path.join(fromDir, 'package.json'));
    const manifestPath = require.resolve(`${pkg}/package.json`);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      bin?: string | Record<string, string>;
    };
    const relative = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[bin];
    return relative === undefined ? undefined : path.join(path.dirname(manifestPath), relative);
  } catch {
    return undefined;
  }
}

export function formatAndLint(filePath: string, root: string): FormatResult {
  const extension = path.extname(filePath).toLowerCase();
  if (!PRETTIER_EXTENSIONS.has(extension) || !isInside(filePath, root) || !existsSync(filePath)) {
    return { formatted: false };
  }

  let formatted = false;
  const prettier = resolveBin(root, 'prettier', 'prettier');
  if (prettier !== undefined) {
    const result = spawnSync(
      process.execPath,
      // Only .prettierignore applies here: the file was just edited, so format it even if gitignored.
      [
        prettier,
        '--write',
        '--ignore-unknown',
        '--ignore-path',
        '.prettierignore',
        '--log-level',
        'warn',
        filePath,
      ],
      { cwd: root, encoding: 'utf8' },
    );
    formatted = result.status === 0;
  }

  if (!ESLINT_EXTENSIONS.has(extension)) return { formatted };
  const packageDir = nearestPackageDir(filePath, root);
  const eslint = packageDir === undefined ? undefined : resolveBin(packageDir, 'eslint', 'eslint');
  if (packageDir === undefined || eslint === undefined) return { formatted };

  const lint = spawnSync(process.execPath, [eslint, '--fix', '--no-warn-ignored', filePath], {
    cwd: packageDir,
    encoding: 'utf8',
  });
  if (lint.status === 0) return { formatted };
  const problems = `${lint.stdout}${lint.stderr}`.trim();
  return {
    formatted,
    lintProblems: problems === '' ? `eslint exited with ${String(lint.status)}` : problems,
  };
}
