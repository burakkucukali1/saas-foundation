// Part of the PreToolUse guard: Claude may push only a stage branch, in one exact form, and never
// merges a pull request (CLAUDE.md, working agreements). An allowlist, because a denylist of flags and
// refspecs is easy to get around (combined flags, `git -C . push`, `HEAD:refs/heads/main`, ...).
// Best effort only. The repository has no GitHub branch protection (GitHub Free, Stage 0 decision), so
// this guard and the deny rules in .claude/settings.json are the only protection for `main`.

/** The only accepted push: `git push [-u|--set-upstream] origin stage/<name>`. */
const ALLOWED_PUSH = /^git push (?:(?:-u|--set-upstream) )?origin stage\/[a-z0-9][a-z0-9._-]*$/;

/** git options before the subcommand that take a separate value (`git -C dir push`). */
const GIT_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
  '--config-env',
]);

/**
 * Configuration that changes where or how the allowed push goes: push refspecs, push URLs and
 * mirroring of a remote, aliases (a hidden `push -f`), push URL rewriting and push defaults.
 */
const PUSH_CONFIG =
  /(^|=)(remote\.[^=\s]*\.(push|pushurl|mirror)|alias\.|url\.[^=\s]*\.pushinsteadof|push\.)/i;

const PUSH_REFUSED =
  'git push is allowed only as `git push -u origin stage/<name>` (no force, no other branch or refspec)';
const MERGE_REFUSED = 'merging pull requests is left to the user';
const GH_API_REFUSED = 'changing GitHub settings or data through gh api is left to the user';

/** Splits a command line into simple commands. Quotes are ignored, so `sh -c "..."` is split too. */
function segments(command: string): string[][] {
  return command
    .split(/;|&&|\|\||[|&\n()`]|\$\(/)
    .map((segment) =>
      segment
        .replace(/['"]/g, ' ')
        .split(/\s+/)
        .filter((word) => word !== ''),
    )
    .filter((words) => words.length > 0);
}

function isGit(word: string): boolean {
  return /(^|[\\/])git(\.exe)?$/i.test(word);
}

function classifyGit(words: readonly string[]): string | undefined {
  const start = words.findIndex(isGit);
  if (start === -1) return undefined;
  let index = start + 1;
  while (index < words.length) {
    const word = words[index] ?? '';
    if (GIT_OPTIONS_WITH_VALUE.has(word)) index += 2;
    else if (word.startsWith('-')) index += 1;
    else break;
  }
  const subcommand = words[index];
  const globalOptions = words.slice(start + 1, index);

  if (words.some((word) => /^GIT_CONFIG_/i.test(word))) {
    return 'git configuration through GIT_CONFIG_* variables is refused';
  }
  const setsConfig = subcommand === 'config' || globalOptions.includes('-c');
  if (setsConfig && words.some((word) => PUSH_CONFIG.test(word))) {
    return 'changing push, remote or alias configuration is left to the user';
  }
  if (subcommand === 'send-pack' || (subcommand === 'subtree' && words.includes('push'))) {
    return PUSH_REFUSED;
  }
  if (subcommand !== 'push') return undefined;
  const normalized = ['git', ...words.slice(index)].join(' ');
  return ALLOWED_PUSH.test(normalized) ? undefined : PUSH_REFUSED;
}

/** The HTTP method of a `gh api` call, if one is given (`-X POST`, `-XPOST`, `--method=PUT`). */
function apiMethod(words: readonly string[]): string | undefined {
  const index = words.findIndex((word) => /^(-X|--method)/.test(word));
  if (index === -1) return undefined;
  const inline = (words[index] ?? '').replace(/^(-X|--method=?)/, '');
  return inline === '' ? words[index + 1] : inline;
}

function classifyGh(words: readonly string[]): string | undefined {
  const gh = words.findIndex((word) => /(^|[\\/])gh(\.exe)?$/i.test(word));
  if (gh === -1) return undefined;
  const rest = words.slice(gh + 1);
  // Covers `pr merge`, REST `.../merge`, and GraphQL mergePullRequest / enablePullRequestAutoMerge.
  if (rest.some((word) => /merge/i.test(word))) return MERGE_REFUSED;
  if (rest.includes('api')) {
    const method = apiMethod(rest);
    const writes = method !== undefined && method.toUpperCase() !== 'GET';
    if (writes || rest.some((word) => /rulesets|\/protection/i.test(word))) return GH_API_REFUSED;
  }
  return undefined;
}

/** Returns why the shell command is refused, or undefined when it does not push or merge. */
export function classifyGitCommand(command: string): string | undefined {
  for (const words of segments(command)) {
    const reason = classifyGit(words) ?? classifyGh(words);
    if (reason !== undefined) return reason;
  }
  return undefined;
}
