// Part of the PreToolUse guard (docs/adr/0014, CLAUDE.md working agreements): Claude may push only a
// stage branch, open a pull request from a stage branch into main, squash-merge it, and delete a
// stage branch whose pull request was merged (docs/adr/0030), each in one exact form, from the
// project directory. It may also create and push one new release tag, but only after the user
// confirmed that tag on that commit in the chat: the guard cannot see that confirmation. Other `gh` commands are allowed only when they read. An
// allowlist, because a denylist of flags and refspecs is easy to get around (combined flags,
// `git -C . push`, `HEAD:refs/heads/main`, `gh api -f`, ...). Best effort only: a shell can always
// hide a command better than a pattern can find it. The repository has no GitHub branch protection
// (GitHub Free, Stage 0 decision), so this guard and the rules in .claude/settings.json are the only
// protection for `main`.

/** The only accepted push: `git push [-u|--set-upstream] origin stage/<name>`. */
const ALLOWED_PUSH = /^git push (?:(?:-u|--set-upstream) )?origin stage\/[a-z0-9][a-z0-9._-]*$/;

const STAGE_BRANCH = /^stage\/[a-z0-9][a-z0-9._-]*$/;

/**
 * The only accepted deletion of a remote branch: `git push origin --delete stage/<name>`, one branch,
 * by its short name (docs/adr/0030). Whether it may go also depends on its pull requests.
 */
const ALLOWED_DELETE = /^git push origin --delete (stage\/[a-z0-9][a-z0-9._-]*)$/;

/** A release tag, `v<major>.<minor>.<patch>`, without leading zeros, pre-release or build part. */
const VERSION_TAG = 'v(?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)';

/** The only accepted push of a tag: `git push origin v1.2.3`. */
const ALLOWED_TAG_PUSH = new RegExp(`^git push origin (${VERSION_TAG})$`);

/** The start of the only accepted new tag: `git tag -a v1.2.3 <full commit hash>`, then `-m` texts. */
const ALLOWED_TAG_CREATE = new RegExp(`^git tag -a (${VERSION_TAG}) [0-9a-f]{40}$`);

/** `git tag` options that make it list or verify, whatever follows; without one it creates a tag. */
const TAG_READ_MODE = /^(-l|--list|-n[0-9]*|--(no-)?(contains|merged)|--points-at|-v|--verify)$/;

/** Further options of a listing. */
const TAG_READ_OPTION = /^(--sort=.+|--format=.+|-i|--ignore-case)$/;

/**
 * `git fetch` and `git pull` arguments that can move or delete a local tag: a refspec into the tags,
 * a forced update, `--prune-tags`. (`git fetch --prune` and `--ff-only` stay allowed.)
 */
const FETCH_WRITES_TAGS = /:(refs\/)?tags\/|^--(force|prune-tags)|^-[a-zA-Z]*[fP]/;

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
 * Configuration that changes where or how the allowed push goes: push refspecs, push URLs, the
 * remote's URL and mirroring, aliases (a hidden `push -f`), push URL rewriting and push defaults;
 * and the settings that make git run a command of their own (pager, editors, ssh, diff, fsmonitor).
 */
const PUSH_CONFIG =
  /(^|=)(include\.|includeif\.|remote\.[^=\s]*\.(push|pushurl|mirror|url)|alias\.|core\.(hookspath|pager|editor|sshcommand|fsmonitor)|sequence\.editor|pager\.|diff\.external|url\.[^=\s]*\.(push)?insteadof|push\.)/i;

/** `git config` options that only read. */
const CONFIG_READ = /^(--get|--get-all|--get-regexp|--list|-l)$/;

/** `gh pr` subcommands that only read. */
const READ_ONLY_PR: ReadonlySet<string> = new Set(['view', 'list', 'status', 'checks', 'diff']);

/** Other `gh` commands that only read: command group → its read-only subcommands. */
const READ_ONLY_GH: Readonly<Record<string, ReadonlySet<string>>> = {
  run: new Set(['view', 'list', 'watch']),
  workflow: new Set(['view', 'list']),
  issue: new Set(['view', 'list', 'status']),
  repo: new Set(['view']),
  auth: new Set(['status']),
  release: new Set(['view', 'list']),
};

/** `gh api` flags that send a body, which makes gh use POST without `-X`. */
const API_BODY_FLAG = /^(-f|-F|--field|--raw-field|--input)/;

/** Environment that points git or gh at another repository, host or account. */
const OTHER_TARGET =
  /(^|[:$])(GH_REPO|GH_HOST|GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GIT_DIR|GIT_WORK_TREE)\b/i;

/**
 * Environment that makes git run a command of its own (editors, pager, ssh, external diff,
 * askpass, its programs' directory): set in a command, it could run a push the guard never sees.
 */
const RUNS_COMMAND =
  /(^|[:$])(GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_PAGER|GIT_SSH|GIT_SSH_COMMAND|GIT_EXTERNAL_DIFF|GIT_ASKPASS|SSH_ASKPASS|GIT_EXEC_PATH|GIT_PROXY_COMMAND|EDITOR|VISUAL|PAGER)=?$/i;

/** git's subcommands that write refs on a remote. */
const PUSH_WORD = /^(push|send-pack|receive-pack|http-push)$/;

/** Commands that change the directory, so a later `gh` or `git` acts on another repository. */
const CHANGES_DIRECTORY = /^(cd|pushd|popd|chdir|set-location|sl|push-location)$/i;

const PUSH_REFUSED =
  'git push is allowed only as `git push -u origin stage/<name>` (no force, no other branch or refspec), `git push origin --delete stage/<name>` for one merged stage branch, or `git push origin v<major>.<minor>.<patch>` for one new release tag the user confirmed';
const TAG_REFUSED =
  'a tag is created only as `git tag -a v<major>.<minor>.<patch> <full commit hash> -m <text>`, after the user confirmed that tag; moving, replacing and deleting tags is refused (list tags with `git tag --list`)';
const TAG_UNKNOWN =
  'a release tag is created or pushed only when the tags here and on GitHub can be read, and they could not be';
const TAG_EXISTS = 'this tag exists already, and a tag is never moved or reused';
const TAG_ALONE =
  "a release tag is created or pushed only by a command of its own that starts with `git`, from the project's root directory";
const TAG_NOT_HERE = 'a tag is pushed only when it exists here as an annotated tag';
const DELETE_UNKNOWN =
  'a stage branch is deleted only when its pull requests can be read, and they could not be';
const DELETE_OPEN = 'a stage branch with an open pull request is not deleted';
const SEVERAL_REFS =
  'one stage branch is deleted per command, and one tag created or pushed per command';
const DELETE_UNMERGED =
  'a stage branch is deleted only after its pull request from this repository was merged';
const MERGE_REFUSED =
  'a pull request may be merged only as `gh pr merge stage/<name> --squash --delete-branch`';
const PR_CREATE_REFUSED =
  'a pull request may be opened only as `gh pr create --base main --head stage/<name> --title <words> --body-file <file>`';
const PR_CHANGE_REFUSED = 'changing a pull request in any other way is left to the user';
const GH_API_REFUSED = 'changing GitHub settings or data through gh api is left to the user';
const GH_REFUSED = 'this gh command changes GitHub, which is left to the user';
const TARGET_REFUSED =
  'pointing git or gh at another repository, host, account or directory is refused';
const WILDCARD_REFUSED = 'a wildcard that could stand for git or gh is refused';
const EXPANSION_REFUSED = 'a $ expansion in a git or gh command, or in a variable name, is refused';
/** Commands that set a variable whose name a later word gives. */
const SETS_VARIABLE =
  /^(export|declare|typeset|readonly|local|printf|set|setx|set-item|new-item|set-variable|sv)$/i;
/**
 * A line that pushes, merges or calls git or gh may hold only these characters: letters, digits,
 * whitespace and `_ . , : / = % # ! ' " < > | & ; ~ ^ + -`. Everything else is a way for a shell to
 * build a word at run time (`` ` ``, `$`, `{}`, `()`, `[]`, `?`, `*`, a backslash escape such as
 * `pu\sh`) or something the guard does not need to read: an allowlist, since a list of the ways to
 * build words never ended. `@` is allowed inside a word (`git@github.com`), not at its start.
 */
const BUILDS_WORDS = /[^A-Za-z0-9 \t\r\n_.,:/=%#!'"<>|&;~^+-]|(^|[\s;|&])@/;

/**
 * Whether quoted text holds a command separator or redirection (`"stage/x;x"`), is empty (`""`,
 * an argument the shell passes and the guard would drop), or a quote is left open. The guard splits a line before it reads quotes, so such a separator would end a
 * command for the guard and not for the shell.
 */
function quotesHideSeparator(command: string): boolean {
  let quote: string | undefined;
  let empty = false;
  for (const character of command) {
    if (quote === undefined) {
      if (character === "'" || character === '"') {
        quote = character;
        empty = true;
      }
    } else if (character === quote) {
      if (empty) return true;
      quote = undefined;
    } else if (/[;|&<>\r\n]/.test(character)) {
      return true;
    } else {
      empty = false;
    }
  }
  return quote !== undefined;
}

/** Commands that run the command after them (`command git`, `exec git`, `timeout 5 git`). */
const WRAPPERS =
  /^(env|command|exec|builtin|nohup|time|nice|timeout|sudo|doas|stdbuf|ionice|chrt|setsid)$/i;

/** The program a simple command runs: past assignments, wrappers and their flags and numbers. */
function programWord(words: readonly string[]): string | undefined {
  return words.find(
    (word) =>
      !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) &&
      !WRAPPERS.test(word) &&
      !word.startsWith('-') &&
      !/^\d+[smhd]?$/.test(word),
  );
}
/** Programs that run text as code (`printf … | sh`, `node -e`), by their name or path. */
const INTERPRETER =
  /(^|[\\/])(sh|bash|zsh|dash|ksh|fish|pwsh|powershell|cmd|node|deno|bun|python3?|py|perl|ruby|php|osascript|wsl)(\.exe)?$/i;
const BUILDS_REFUSED =
  'a command line that pushes, merges or calls git or gh uses plain words only: letters, digits and _ . , : / = % # ! \' " < > | & ; ~ ^ + - (no backslash, $, backticks, brackets, braces, parentheses, wildcards, @ or interpreters)';
const QUOTED_SEPARATOR_REFUSED =
  'a ; | & < > or line break inside quotes, empty quotes, or an unclosed quote, is refused on a line that pushes or calls git or gh';
const RUNS_REFUSED =
  'setting a variable that makes git run a command (editor, pager, ssh, diff) is refused';
const INDIRECT_REFUSED = 'running git or gh through a variable is refused';
const OUTSIDE_REFUSED = 'pushing, opening and merging run only from the project directory';
const TOKEN_REFUSED = 'printing a token is refused';
const META_REFUSED =
  'shell indirection (command substitution, brace expansion, aliases, functions, eval) in a command that pushes, merges or calls git or gh is refused';

/** Words that make a command worth the stricter check below, after quotes and escapes are gone. */
const SENSITIVE = /push|merge|\bapi\b|\bgh\b|\bgit\b|remote|insteadof/i;

/**
 * Ways a shell can build a command name the patterns cannot see: `gi$()t`, `${G}`, `{git,push}`,
 * `gi[t]`, `alias x=git`, `f(){ git "$@"; }`, `eval`, PowerShell `& ('gi'+'t')` and `iex`.
 */
const META =
  /[@!+?*]\(|\$\(|\$\{|\{[^}\s]*,[^}]*\}|[A-Za-z/]\[[^\]\s]*\]|\(\s*\)\s*\{|&\s*\(|(^|[\s;])\.\s*\(|\b(alias|unalias|function|eval|iex|invoke-expression|invoke-command|set-alias|new-alias|start-process|xargs|parallel|rush)\b/i;

/** A pull request whose head is a given branch, as `gh pr list --json state,isCrossRepository` gives it. */
export interface BranchPullRequest {
  readonly state: string;
  readonly isCrossRepository: boolean;
}

/** Where a release tag exists already. */
export interface ReleaseTagState {
  /** In this repository: not at all, as an annotated tag, or as something else. */
  readonly local: 'none' | 'annotated' | 'other';
  readonly onRemote: boolean;
}

/** An allowed form that also depends on the state of the repository or of GitHub. */
interface StateCheck {
  readonly action: 'delete-branch' | 'create-tag' | 'push-tag';
  readonly name: string;
}

export interface GuardContext {
  /** False when the command runs anywhere but in the project's root directory. */
  readonly atProjectRoot?: boolean;
  /** False when the command runs outside the project directory. */
  readonly insideProject?: boolean;
  /**
   * The pull requests whose head is `branch`, or undefined when they cannot be read. Asked only for
   * the allowed deletion form; without it, every deletion is refused.
   */
  readonly pullRequestsOf?: (branch: string) => readonly BranchPullRequest[] | undefined;
  /**
   * Where `tag` exists, or undefined when that cannot be read. Asked only for the allowed tag
   * forms; without it, both are refused.
   */
  readonly releaseTagState?: (tag: string) => ReleaseTagState | undefined;
}

/**
 * Splits a command line into simple commands. A line continued with a backslash (Bash) or a
 * backtick (PowerShell) is joined first, as the shell joins it, so a refspec on the next line is
 * part of the same push. Quotes and backticks are then removed, as the shell would, so `g''h` and
 * PowerShell's ``g`h`` read as `gh`; `sh -c "..."` is split as well.
 */
function segments(command: string): string[][] {
  return command
    .replace(/[\\`][ \t]*\r?\n/g, ' ')
    .replace(/['"`]/g, '')
    .split(/;|&&|\|\||[|&\n()]|\$\(/)
    .map((segment) => segment.split(/\s+/).filter((word) => word !== ''))
    .filter((words) => words.length > 0);
}

/** The word as a shell may read it: with and without backslash escapes (`g\h`). */
function variants(word: string): string[] {
  return [word, word.replace(/\\/g, '')];
}

function isGit(word: string): boolean {
  return variants(word).some((variant) => /(^|[\\/=]|^-[A-Za-z])git(\.exe)?$/i.test(variant));
}

/** git's own programs that write refs, run directly (`.../libexec/git-core/git-push`). */
function isGitWriter(word: string): boolean {
  return variants(word).some((variant) =>
    /(^|[\\/])git-(push|send-pack|receive-pack|http-push|subtree|remote-[a-z0-9]+)(\.exe)?$/i.test(
      variant,
    ),
  );
}

/** Program names a wildcard must not stand for. */
const TOOL_NAMES = [
  'git',
  'git.exe',
  'gh',
  'gh.exe',
  'git-push',
  'git-send-pack',
  'git-receive-pack',
  'git-http-push',
  'git-subtree',
  'git-remote-http',
  'git-remote-https',
  'git-remote-ssh',
];

/**
 * Whether a word with a wildcard (`gi?`, `/usr/bin/g*`, `g[h]`) could expand to git, gh or one of
 * git's push programs. A pattern that cannot be read counts as one that could.
 */
function globNamesTool(word: string): boolean {
  if (!/[?*[]/.test(word)) return false;
  const last = word.split(/[\\/]/).at(-1) ?? word;
  const source = last
    .replace(/[.+^${}()|\\]/g, '\\$&')
    .replace(/\[!/g, '[^')
    .replace(/\?/g, '.')
    .replace(/\*/g, '.*');
  try {
    const pattern = new RegExp(`^${source}$`, 'i');
    return TOOL_NAMES.some((name) => pattern.test(name));
  } catch {
    return true;
  }
}

/** Loosely, a word that ends in git: `--exec=git`, `-qxgit`, `x=git`. Only counts gits. */
function endsInGit(word: string): boolean {
  return variants(word).some((variant) => /git(\.exe)?$/i.test(variant));
}

function isGh(word: string): boolean {
  return variants(word).some((variant) => /(^|[\\/])gh(\.exe)?$/i.test(variant));
}

/** Why deleting `branch` is refused, or undefined when its pull request was merged and none is open. */
function deletionRefusal(branch: string, context: GuardContext): string | undefined {
  const pullRequests = context.pullRequestsOf?.(branch);
  if (pullRequests === undefined) return DELETE_UNKNOWN;
  if (pullRequests.some((pull) => pull.state === 'OPEN')) return DELETE_OPEN;
  const merged = pullRequests.some((pull) => pull.state === 'MERGED' && !pull.isCrossRepository);
  return merged ? undefined : DELETE_UNMERGED;
}

/** Why creating or pushing `tag` is refused, or undefined when it is new and, for a push, here. */
function tagRefusal(
  tag: string,
  action: 'create-tag' | 'push-tag',
  context: GuardContext,
): string | undefined {
  const state = context.releaseTagState?.(tag);
  if (state === undefined) return TAG_UNKNOWN;
  if (state.onRemote) return TAG_EXISTS;
  if (action === 'create-tag') return state.local === 'none' ? undefined : TAG_EXISTS;
  return state.local === 'annotated' ? undefined : TAG_NOT_HERE;
}

function stateRefusal(check: StateCheck, context: GuardContext): string | undefined {
  return check.action === 'delete-branch'
    ? deletionRefusal(check.name, context)
    : tagRefusal(check.name, check.action, context);
}

/**
 * Classifies `git tag …`: a listing, or the one form that creates a release tag. After the commit
 * only `-m` and words that are no flags may follow, since quotes are gone here: a text cannot carry
 * another flag, and a text with a word that starts with `-` is refused too.
 */
function classifyTag(
  args: readonly string[],
  globalOptions: readonly string[],
  checks: StateCheck[],
): string | undefined {
  const [mode] = args;
  if (mode === undefined) return undefined;
  if (TAG_READ_MODE.test(mode)) {
    const readsOnly = args.every(
      (word) => !word.startsWith('-') || TAG_READ_MODE.test(word) || TAG_READ_OPTION.test(word),
    );
    return readsOnly ? undefined : TAG_REFUSED;
  }
  const tag = ALLOWED_TAG_CREATE.exec(['git', 'tag', ...args.slice(0, 3)].join(' '))?.[1];
  const texts = args.slice(3);
  const onlyTexts =
    texts[0] === '-m' &&
    texts.every((word, i) =>
      word === '-m' ? (texts[i + 1] ?? '-m') !== '-m' : !word.startsWith('-'),
    );
  if (tag === undefined || !onlyTexts || globalOptions.length > 0) return TAG_REFUSED;
  checks.push({ action: 'create-tag', name: tag });
  return undefined;
}

/**
 * Classifies every git in one simple command. A git after the first is a command that another one
 * runs (`git rebase -x "git push …"`, `git submodule foreach`, a pager set to git): it is checked
 * like the first, and may not push at all, not even the allowed forms.
 */
function classifyGit(words: readonly string[], checks: StateCheck[]): string | undefined {
  if (words.some(isGitWriter)) return PUSH_REFUSED;
  const firstGit = words.findIndex(isGit);
  if (firstGit === -1) return undefined;
  // With a second git in the command, a push word anywhere but as the first git's subcommand
  // belongs to a git that another one runs (`--exec=git push`): refused, however it is spelled.
  // A single git keeps its free text (`git commit -m "push later"`, `git log --grep push`).
  const pushAt = subcommandIndex(words, firstGit);
  if (
    words.filter(endsInGit).length > 1 &&
    words.some(
      (word, i) => i !== pushAt && variants(word).some((variant) => PUSH_WORD.test(variant)),
    )
  ) {
    return PUSH_REFUSED;
  }
  let first = true;
  for (const [start, word] of words.entries()) {
    if (!isGit(word)) continue;
    const found: StateCheck[] = [];
    const reason = classifyGitAt(words, start, found);
    if (reason !== undefined) return reason;
    if (!first && (found.length > 0 || pushesAt(words, start))) return PUSH_REFUSED;
    checks.push(...found);
    first = false;
  }
  return undefined;
}

/** The index of the subcommand of the git at `start`, past its global options. */
function subcommandIndex(words: readonly string[], start: number): number {
  let index = start + 1;
  while (index < words.length) {
    const word = words[index] ?? '';
    if (GIT_OPTIONS_WITH_VALUE.has(word)) index += 2;
    else if (word.startsWith('-')) index += 1;
    else break;
  }
  return index;
}

function pushesAt(words: readonly string[], start: number): boolean {
  return words[subcommandIndex(words, start)] === 'push';
}

/**
 * Classifies the git command at `start`. The allowed deletion and tag forms pass here and are added
 * to `checks`: pull requests and tags are read only after every other check passed.
 */
function classifyGitAt(
  words: readonly string[],
  start: number,
  checks: StateCheck[],
): string | undefined {
  const index = subcommandIndex(words, start);
  const subcommand = words[index];
  const globalOptions = words.slice(start + 1, index);

  if (words.some((word) => /^GIT_CONFIG_/i.test(word))) {
    return 'git configuration through GIT_CONFIG_* variables is refused';
  }
  const setsConfig =
    (subcommand === 'config' && !words.some((word) => CONFIG_READ.test(word))) ||
    globalOptions.some((option) => option === '-c' || option.startsWith('--config-env'));
  if (setsConfig && words.some((word) => PUSH_CONFIG.test(word))) {
    return 'changing push, remote or alias configuration is left to the user';
  }
  if (
    subcommand === 'remote' &&
    words.slice(index + 1).some((w) => /^(add|set-url|rename)$/.test(w))
  ) {
    return 'changing the remotes is left to the user';
  }
  if (subcommand === 'send-pack' || (subcommand === 'subtree' && words.includes('push'))) {
    return PUSH_REFUSED;
  }
  if (subcommand === 'tag') return classifyTag(words.slice(index + 1), globalOptions, checks);
  // The plumbing behind `git tag -f` and `-d`; `--stdin` hides the refs from the guard.
  if (subcommand === 'update-ref' && words.some((word) => /refs\/tags|^--std/i.test(word))) {
    return TAG_REFUSED;
  }
  if (subcommand === 'fetch' || subcommand === 'pull') {
    return words.slice(index + 1).some((word) => FETCH_WRITES_TAGS.test(word))
      ? TAG_REFUSED
      : undefined;
  }
  if (subcommand !== 'push') return undefined;
  // Every word to the end of the command: a later word that looks like git (`refs/heads/git`)
  // does not end the push's arguments.
  const normalized = ['git', ...words.slice(index)].join(' ');
  if (globalOptions.length > 0) return PUSH_REFUSED;
  const deletion = ALLOWED_DELETE.exec(normalized)?.[1];
  if (deletion !== undefined) {
    checks.push({ action: 'delete-branch', name: deletion });
    return undefined;
  }
  const tag = ALLOWED_TAG_PUSH.exec(normalized)?.[1];
  if (tag !== undefined) {
    checks.push({ action: 'push-tag', name: tag });
    return undefined;
  }
  return ALLOWED_PUSH.test(normalized) ? undefined : PUSH_REFUSED;
}

/**
 * `gh pr create --base main --head stage/<name> --title <words> --body-file <file>`. Title words may
 * not start with `-`, so the title cannot carry another flag (`--repo`, a second `--base`).
 */
function isAllowedPrCreate(rest: readonly string[]): boolean {
  const [pr, create, base, main, head, branch, title, ...tail] = rest;
  if (pr !== 'pr' || create !== 'create') return false;
  if (base !== '--base' || main !== 'main' || head !== '--head') return false;
  if (branch === undefined || !STAGE_BRANCH.test(branch) || title !== '--title') return false;
  const bodyFlag = tail.length - 2;
  const titleWords = tail.slice(0, bodyFlag);
  return (
    titleWords.length > 0 &&
    titleWords.every((word) => !word.startsWith('-')) &&
    tail[bodyFlag] === '--body-file' &&
    !(tail[bodyFlag + 1] ?? '-').startsWith('-')
  );
}

/** `gh pr merge stage/<name> --squash --delete-branch`: nothing else, so no `--admin` or `--auto`. */
function isAllowedPrMerge(rest: readonly string[]): boolean {
  const [pr, merge, branch, squash, deleteBranch, ...tail] = rest;
  return (
    pr === 'pr' &&
    merge === 'merge' &&
    branch !== undefined &&
    STAGE_BRANCH.test(branch) &&
    squash === '--squash' &&
    deleteBranch === '--delete-branch' &&
    tail.length === 0
  );
}

/**
 * Whether every method flag of a `gh api` call says GET. Only `-X GET`, `-XGET`, `--method GET`
 * and `--method=GET` are understood; combined short flags (`-iXPATCH`) count as another method.
 */
function onlyGetMethods(words: readonly string[]): boolean {
  return words.every((word, index) => {
    if (word === '-X' || word === '--method') return words[index + 1]?.toUpperCase() === 'GET';
    if (/^(-X|--method=)/.test(word))
      return word.replace(/^(-X|--method=)/, '').toUpperCase() === 'GET';
    // Any other short-flag group that holds X, f or F: a method or a body field.
    return !/^-[A-Za-z]*[XfF]/.test(word) || word.startsWith('--');
  });
}

/** `gh api` that only reads: no method but GET, no body, no GraphQL (queries and mutations alike). */
function isReadOnlyApi(rest: readonly string[]): boolean {
  if (!onlyGetMethods(rest)) return false;
  if (rest.some((word) => API_BODY_FLAG.test(word))) return false;
  if (rest.some((word) => /^graphql$/i.test(word))) return false;
  return !rest.some((word) => /rulesets|\/protection/i.test(word));
}

/** Returns why the `gh` command is refused, or undefined when it may run. */
function classifyGh(rest: readonly string[]): string | undefined {
  const [group = '', subcommand = ''] = rest;
  // Global flags (`-R other/repo`, `--hostname`) are refused with every command.
  if (rest.some((word) => /^(-R|--repo|--hostname)/.test(word))) return TARGET_REFUSED;
  // `gh auth status --show-token` would print the token into the conversation.
  if (rest.some((word) => /^(-t|--show-token)(=|$)/.test(word))) return TOKEN_REFUSED;
  if (group === '--version' || group === 'version' || group === '--help' || group === 'help') {
    return undefined;
  }
  // Only the subcommand decides, so a read may name fields such as `mergedAt`. Anything before
  // `pr` (a global flag) leaves `group` as something else, which the allowlist below refuses.
  if (group === 'pr') {
    if (subcommand === 'create') return isAllowedPrCreate(rest) ? undefined : PR_CREATE_REFUSED;
    if (subcommand === 'merge') return isAllowedPrMerge(rest) ? undefined : MERGE_REFUSED;
    return READ_ONLY_PR.has(subcommand) ? undefined : PR_CHANGE_REFUSED;
  }
  if (group === 'api') {
    // REST `.../merge`, GraphQL mergePullRequest and enablePullRequestAutoMerge.
    if (rest.some((word) => /merge/i.test(word))) return MERGE_REFUSED;
    return isReadOnlyApi(rest) ? undefined : GH_API_REFUSED;
  }
  return READ_ONLY_GH[group]?.has(subcommand) === true ? undefined : GH_REFUSED;
}

/** The command word of a simple command, after `VAR=value` assignments and `env`. */
function commandWord(words: readonly string[]): string | undefined {
  return words.find((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) && word !== 'env');
}

/** Returns why the shell command is refused, or undefined when it may run. */
export function classifyGitCommand(
  command: string,
  context: GuardContext = {},
): string | undefined {
  const all = segments(command);
  const checks: StateCheck[] = [];
  const reason = classifySegments(all, context, checks);
  if (reason !== undefined) return reason;
  // Checked after the plain patterns, so their more specific reasons come first.
  const plain = command.replace(/['"`\\]/g, '');
  if (SENSITIVE.test(plain) && META.test(command)) return META_REFUSED;
  // Past the specific checks: a line that pushes, merges or calls git or gh uses plain words only.
  // Whatever lets a shell build a word at run time (Bash backticks, braces, PowerShell
  // expressions and splatting, `$`) or run text as code (an interpreter) is refused, because the
  // guard reads the text, not what the shell makes of it.
  if (SENSITIVE.test(plain)) {
    if (BUILDS_WORDS.test(command)) return BUILDS_REFUSED;
    if (quotesHideSeparator(command)) return QUOTED_SEPARATOR_REFUSED;
    if (all.some((words) => INTERPRETER.test(commandWord(words) ?? ''))) return BUILDS_REFUSED;
  }
  // Last, so GitHub is asked only for a command that nothing else refuses.
  if (checks.length > 1) return SEVERAL_REFS;
  const [check] = checks;
  // The lookup reads the project's repository, so the tag command must run there and nowhere else:
  // no wrapper (`env -C dir git`), no other command on the line, no nested repository.
  if (
    check !== undefined &&
    check.action !== 'delete-branch' &&
    (all.length !== 1 || all[0]?.[0] !== 'git' || context.atProjectRoot === false)
  ) {
    return TAG_ALONE;
  }
  return check === undefined ? undefined : stateRefusal(check, context);
}

function classifySegments(
  all: readonly (readonly string[])[],
  context: GuardContext,
  checks: StateCheck[],
): string | undefined {
  let writes = false;
  let changesDirectory = false;
  const sensitive = all.some((words) => SENSITIVE.test(words.join(' ')));
  for (const words of all) {
    const first = commandWord(words) ?? '';
    if (CHANGES_DIRECTORY.test(programWord(words) ?? first)) changesDirectory = true;
    const usesGit = words.some(isGit);
    const gh = words.findIndex(isGh);
    if ((usesGit || gh !== -1) && words.some((word) => OTHER_TARGET.test(word))) {
      return TARGET_REFUSED;
    }
    if (first.includes('$') && words.some((w) => /^(push|pr|api|merge|alias|repo)$/.test(w))) {
      return INDIRECT_REFUSED;
    }
    // A `$` expansion anywhere in a git or gh command can spell what the checks look for
    // (`git pu$X'sh'`, `gh api -$Y'X' PATCH`); and in a command that sets variables, a name.
    if (
      (usesGit || gh !== -1 || words.some(endsInGit) || SETS_VARIABLE.test(first)) &&
      words.some((word) => word.includes('$'))
    ) {
      return EXPANSION_REFUSED;
    }
    // Setting one of them at all, since a shell session keeps it (`export GH_REPO=...`,
    // `$env:GH_REPO = ...`, `set GH_REPO=...`).
    if (
      words.some(
        (word, i) => OTHER_TARGET.test(word) && (word.includes('=') || words[i + 1] === '='),
      )
    ) {
      return TARGET_REFUSED;
    }
    // Named at all, with or without `=`: `export NAME`, `printf -v NAME`, `Set-Item env:NAME`.
    if (words.some((word) => RUNS_COMMAND.test(word.split('=')[0] ?? ''))) return RUNS_REFUSED;
    if (words.some((word) => OTHER_TARGET.test(word.split('=')[0] ?? ''))) return TARGET_REFUSED;
    // A wildcard as the program, or anywhere in a command line that pushes or calls git or gh.
    if (words.some((word) => (word === first || sensitive) && globNamesTool(word))) {
      return WILDCARD_REFUSED;
    }
    // A program whose name the shell builds (`command /usr/bin/gi? …`, `${G}t`) is refused on any
    // line, so that running git needs `git` spelled out, which makes the line sensitive.
    if (/[$`{}?*[\]]/.test(programWord(words) ?? '')) return BUILDS_REFUSED;
    const reason =
      classifyGit(words, checks) ?? (gh === -1 ? undefined : classifyGh(words.slice(gh + 1)));
    if (reason !== undefined) return reason;
    // `env -C dir git push`: a wrapper can change the directory, too.
    if (WRAPPERS.test(words[0] ?? '') && words.some((w) => /^(-C|--chdir)/.test(w))) {
      changesDirectory = true;
    }
    // Past the checks above, a git segment with `push` is the allowed push, and a gh segment with
    // `create` or `merge` is the allowed pull request command.
    if (usesGit && words.includes('push')) writes = true;
    if (gh !== -1 && words.some((w) => w === 'create' || w === 'merge')) writes = true;
  }
  if (checks.length > 0) writes = true;
  if (writes && changesDirectory) return TARGET_REFUSED;
  if (writes && context.insideProject === false) return OUTSIDE_REFUSED;
  return undefined;
}
