import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { repoRoot } from '../src/project/repo-root.ts';
import {
  linkTemplateModules,
  SAMPLE_DIR,
  TEMPLATE_MODULES,
  unlinkTemplateModules,
} from '../src/service/template-link.ts';
import { generateService, renderTemplate, TEMPLATE_DIR } from '../src/service/template.ts';

/** Whether this machine may create a real symlink (Windows without developer mode may not). */
const canSymlink = ((): boolean => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'template-link-probe-'));
  try {
    symlinkSync('.', path.join(dir, 'probe'), 'dir');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

const roots: string[] = [];

/** A repository root with a small template and a sample that has installed dependencies. */
function fakeRoot(options: { sample?: boolean; installed?: boolean } = {}): string {
  const { sample = true, installed = true } = options;
  const root = mkdtempSync(path.join(os.tmpdir(), 'template-link-'));
  roots.push(root);
  const write = (relative: string, content: string): void => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  write(`${TEMPLATE_DIR}/package.json.template`, '{ "name": "@workspace/__name__-service" }\n');
  write(`${TEMPLATE_DIR}/src/config.ts`, "export const SERVICE_NAME = '__name__';\n");
  if (sample) write(`${SAMPLE_DIR}/package.json`, '{ "name": "@workspace/sample-service" }\n');
  if (sample && installed) write(`${SAMPLE_DIR}/node_modules/zod/index.js`, 'fictional\n');
  return root;
}

const link = (root: string): string => path.join(root, TEMPLATE_MODULES);
const sampleModules = (root: string): string => path.join(root, SAMPLE_DIR, 'node_modules');
/** A folder link as the platform makes one without extra rights. */
const linkFolder = (target: string, at: string): void => {
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('linkTemplateModules', () => {
  it("links the template's node_modules to the sample's, so an editor resolves its imports", () => {
    const root = fakeRoot();
    expect(linkTemplateModules(root)).toBe('created');
    expect(lstatSync(link(root)).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(link(root), 'zod', 'index.js'), 'utf8')).toBe('fictional\n');
    expect(realpathSync(link(root))).toBe(realpathSync(sampleModules(root)));
  });

  it('keeps a correct link as it is on a second run', () => {
    const root = fakeRoot();
    linkTemplateModules(root);
    // A recreated link would carry the current time, not this one from the past.
    const past = new Date('2020-01-01T00:00:00Z');
    lutimesSync(link(root), past, past);
    expect(linkTemplateModules(root)).toBe('unchanged');
    expect(lstatSync(link(root)).mtimeMs).toBe(past.getTime());
    expect(realpathSync(link(root))).toBe(realpathSync(sampleModules(root)));
  });

  it('replaces a link that points somewhere else, and keeps what it pointed to', () => {
    const root = fakeRoot();
    const elsewhere = path.join(root, 'elsewhere');
    mkdirSync(elsewhere);
    linkFolder(elsewhere, link(root));
    expect(linkTemplateModules(root)).toBe('replaced');
    expect(existsSync(path.join(link(root), 'zod', 'index.js'))).toBe(true);
    expect(existsSync(elsewhere)).toBe(true);
  });

  it('replaces a link whose target is gone', () => {
    const root = fakeRoot();
    const gone = path.join(root, 'gone');
    mkdirSync(gone);
    linkFolder(gone, link(root));
    rmSync(gone, { recursive: true });
    expect(linkTemplateModules(root)).toBe('replaced');
    expect(existsSync(path.join(link(root), 'zod', 'index.js'))).toBe(true);
  });

  it('refuses a real node_modules folder in the template instead of deleting it', () => {
    const root = fakeRoot();
    mkdirSync(path.join(link(root), 'kept'), { recursive: true });
    expect(() => linkTemplateModules(root)).toThrow(/real folder/);
    expect(existsSync(path.join(link(root), 'kept'))).toBe(true);
  });

  it('asks for pnpm install when the sample has no dependencies yet', () => {
    expect(() => linkTemplateModules(fakeRoot({ installed: false }))).toThrow(/pnpm install/);
  });

  it('explains that there is nothing to link once the sample was removed', () => {
    expect(() => linkTemplateModules(fakeRoot({ sample: false }))).toThrow(/remove-sample/);
  });

  it('refuses a repository without the template', () => {
    const root = fakeRoot();
    rmSync(path.join(root, TEMPLATE_DIR), { recursive: true });
    expect(() => linkTemplateModules(root)).toThrow(/does not exist/);
  });
});

describe('unlinkTemplateModules', () => {
  it('removes the link and nothing behind it', () => {
    const root = fakeRoot();
    linkTemplateModules(root);
    expect(unlinkTemplateModules(root)).toBe(true);
    expect(existsSync(link(root))).toBe(false);
    expect(existsSync(path.join(sampleModules(root), 'zod', 'index.js'))).toBe(true);
  });

  it('leaves a real folder alone, and does nothing without a link', () => {
    const root = fakeRoot();
    expect(unlinkTemplateModules(root)).toBe(false);
    mkdirSync(path.join(link(root), 'kept'), { recursive: true });
    expect(unlinkTemplateModules(root)).toBe(false);
    expect(existsSync(path.join(link(root), 'kept'))).toBe(true);
  });
});

describe('a linked template', () => {
  it('renders and generates services without the link or anything behind it', () => {
    const root = fakeRoot();
    linkTemplateModules(root);
    const rendered = renderTemplate(path.join(root, TEMPLATE_DIR), {
      name: 'widgets',
      location: 'services',
    });
    expect([...rendered.keys()].sort()).toEqual(['package.json', 'src/config.ts']);
    const generated = generateService(root, { name: 'widgets', location: 'services' });
    expect(existsSync(path.join(root, generated, 'node_modules'))).toBe(false);
  });

  it('never follows a link in the template, whatever its name', () => {
    const root = fakeRoot();
    const outside = path.join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'x.ts'), 'export const x = 1;\n');
    linkFolder(outside, path.join(root, TEMPLATE_DIR, 'src', 'linked'));
    const rendered = renderTemplate(path.join(root, TEMPLATE_DIR), {
      name: 'widgets',
      location: 'services',
    });
    expect([...rendered.keys()].sort()).toEqual(['package.json', 'src/config.ts']);
  });

  it("is ignored by the repository's .gitignore although git sees a link as a file", () => {
    // git check-ignore takes a path that does not exist as a file, which is how git sees a symlink
    // on Linux and macOS: `node_modules/` alone does not match it (the control below).
    const repo = gitRepo('node_modules/\n');
    expect(git(repo, 'check-ignore', '-q', TEMPLATE_MODULES).status).toBe(1);
    copyFileSync(path.join(repoRoot, '.gitignore'), path.join(repo, '.gitignore'));
    expect(git(repo, 'check-ignore', '-q', TEMPLATE_MODULES).status).toBe(0);
  });

  it.skipIf(!canSymlink)(
    "keeps a real symlink out of git status with the repository's .gitignore",
    () => {
      const repo = gitRepo('');
      copyFileSync(path.join(repoRoot, '.gitignore'), path.join(repo, '.gitignore'));
      mkdirSync(path.join(repo, 'target'));
      mkdirSync(path.join(repo, TEMPLATE_DIR), { recursive: true });
      symlinkSync(path.join('..', '..', 'target'), path.join(repo, TEMPLATE_MODULES), 'dir');
      const status = git(repo, 'status', '--porcelain', '--untracked-files=all');
      expect(status.stdout).not.toContain('node_modules');
      expect(git(repo, 'check-ignore', '-q', TEMPLATE_MODULES).status).toBe(0);
    },
  );
});

/** A new git repository (`<temp>/repo`) with this .gitignore, removed after the test. */
function gitRepo(gitignore: string): string {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'template-link-git-'));
  roots.push(temp);
  // An empty global configuration beside the repository: git on Windows cannot read os.devNull.
  writeFileSync(path.join(temp, 'gitconfig'), '');
  const repo = path.join(temp, 'repo');
  mkdirSync(repo);
  writeFileSync(path.join(repo, '.gitignore'), gitignore);
  expect(git(repo, 'init', '-q').status).toBe(0);
  return repo;
}

/** git without the developer's own configuration or global excludes, which could hide a gap. */
function git(repo: string, ...args: string[]): ReturnType<typeof spawnSync> {
  return spawnSync('git', ['-c', 'core.excludesFile=', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: path.join(path.dirname(repo), 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
    },
    timeout: 15_000,
  });
}
