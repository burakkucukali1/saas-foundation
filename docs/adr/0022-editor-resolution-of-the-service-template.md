# 0022. Let editors resolve the service template through a link to the sample's dependencies

- Status: Accepted
- Date: 2026-12-24

## Context

An editor showed errors in every file of `tooling/service-template`: `File '@workspace/tsconfig/node.json' not found` in its `tsconfig.json`, and `Cannot find module` for `zod` and every `@workspace/*` import.

- The errors appear only in the editor. `pnpm typecheck` and `pnpm verify` pass, and so does `pnpm check:template`.
- The template is not a workspace package on purpose (docs/adr/0007): its manifest is `package.json.template`, with `__name__` placeholders. So pnpm gives it no `node_modules`. The editor uses the template's own `tsconfig.json`, looks for `node_modules` upwards and finds none: not in the template, in `tooling/` or at the root. `tsc -p tooling/service-template/tsconfig.json` shows the same 117 errors.
- The template is already checked through its rendering: `examples/sample` equals the template rendered for `sample` (`pnpm check:template`) and has lint, typecheck, unit, integration and image tests. `pnpm copy:drill` (CI, every pull request) generates another service in a renamed copy and runs `pnpm verify` on it: lint, typecheck and unit tests.

Options considered:

- **Make the template a workspace package.** Its name would be `@workspace/__name__-service`, a second copy of the sample's dependencies would join the lockfile, and Turbo would run its tasks twice. It changes what ADR 0007 decided, for an editor problem.
- **Change the template's `tsconfig.json`** (paths, references). The file is copied into every generated service, so anything editor-specific in it leaks there.
- **Create the link from a root `postinstall`.** It would run in every install, including the image builds, whose install stage has only the manifests (the service Dockerfile), so the script would not be there. (`allowBuilds`, docs/adr/0006, governs the install scripts of dependencies only, not the root's own.)
- **Link the template's `node_modules` to the sample's,** with an explicit command.

## Decision

- `pnpm template:link` makes `tooling/service-template/node_modules` a link to `examples/sample/node_modules`: a directory junction on Windows (no administrator rights needed), a relative symlink elsewhere. Run it once after `pnpm install`, then restart the editor's TypeScript server.
  - The sample's dependencies are the template's, because the sample is the template rendered (`pnpm check:template`).
  - It replaces a link that points elsewhere or nowhere, and refuses a real folder instead of deleting it.
  - Without the sample it explains that there is nothing to link and fails; the template is still checked by `pnpm copy:drill`.
  - `pnpm project:remove-sample` removes the link, which would point nowhere without the sample.
- Nothing tracked changes, and nothing reaches a generated service or an image:
  - `.gitignore` has a line of its own for the link. `node_modules/` matches folders only, and git sees a symlink as a file, so on Linux and macOS that pattern alone would leave the link untracked, ready to be committed, and listed for `pnpm copy:drill`;
  - the renderer behind `pnpm service:new` and `pnpm check:template` walks only real files and folders, and skips `node_modules` by name as well;
  - `pnpm copy:drill` copies only files git tracks or would track;
  - `.dockerignore` excludes `**/node_modules`.
- No new CI check: `pnpm copy:drill` already generates a service and runs `pnpm verify` on it in CI.

## Consequences

- With the link, `tsc -p tooling/service-template/tsconfig.json` and ESLint in the template folder pass, so the editor shows the template's real errors only.
- A developer runs one more command once. Without it the editor still shows the errors; no check fails.
- The link follows the sample's installed dependencies. A dependency added to the template but not yet installed in the sample shows as an error in the editor until `pnpm install`, as in any package.
- **Verified:**
  - `tooling/scripts/test/template-link.test.ts`:
    - the link is created, kept as it is on a second run, and replaced when it points elsewhere or nowhere;
    - a real folder is refused and kept;
    - a missing install, a removed sample and a missing template are explained;
    - `unlinkTemplateModules` removes only a link;
    - a linked template renders and generates a service without the link, and a link of any name inside the template is not followed;
    - the repository's `.gitignore` ignores the link when git sees it as a file (`git check-ignore`), where `node_modules/` alone does not (a control in the same test); git runs without the developer's own configuration or global excludes;
    - where the machine can create symlinks (Linux CI), a real symlink stays out of `git status`.
  - `tooling/scripts/test/remove-sample.test.ts`: removing the sample removes the link.
  - The tests were checked to fail when the real-folder guard is removed, when the renderer follows links, when the `.gitignore` line is removed and when `remove-sample` keeps the link.
  - By hand on Windows, with the link: `pnpm verify` (including `pnpm check:deps`) and `pnpm copy:drill` passed; `pnpm service:new widgets`, `pnpm install`, then typecheck, lint, unit tests (32) and integration tests (23) of the new service passed; the service was then deleted.
  - Not verified on Linux or macOS by hand: this machine cannot create symlinks, so the real-symlink test is skipped here. CI runs it on Linux, with the `git check-ignore` test.
