// Container images of the platform services (docs/adr/0018):
//   `pnpm images:scan [--version <v>]`        builds every service image, writes its SBOM (CycloneDX)
//                                              and Trivy report to .tmp/images, applies the gate
//   `pnpm images:selftest`                     proves the gate fails on a known CRITICAL with a fix
//   `pnpm images:push --version <v> --owner <o>` pushes the scanned images to GHCR (release only;
//                                              `docker login ghcr.io` must have run)
//   `pnpm release:check-tag <tag>`             prints the version a release tag stands for, or fails
// Trivy runs from a pinned image, locally as in CI, like gitleaks (docs/adr/0018).
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { readConfig } from '../project/names.ts';
import { repoRoot } from '../project/repo-root.ts';
import { localImage, registryImage, releaseServices, releaseVersion } from './images.ts';
import { gateSummary, vulnerabilityGate } from './vulnerability-gate.ts';

// v0.77.0 (2026-12-01), the multi-platform index. Not from Docker Hub, and not one of the
// releases compromised in March 2026 (GHSA-69fq-xp46-6x23).
const TRIVY_IMAGE =
  'ghcr.io/aquasecurity/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36';

const WORK_DIR = path.join(repoRoot, '.tmp', 'images');
const CACHE_DIR = path.join(repoRoot, '.tmp', 'trivy-cache');
const SELFTEST_DIR = path.join(repoRoot, 'tooling', 'scripts', 'test', 'fixtures', 'image-scan');
const CI_VERSION = 'ci';

function run(command: string, args: readonly string[]): void {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: repoRoot });
  if (result.error !== undefined)
    throw new Error(`Could not run ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.slice(0, 2).join(' ')} failed (exit ${String(result.status)})`,
    );
  }
}

/** Trivy in its pinned image; /work is the output folder, /cache keeps its database between runs. */
function trivy(args: readonly string[], extraMounts: readonly string[] = []): void {
  mkdirSync(CACHE_DIR, { recursive: true });
  // On Linux the files Trivy writes belong to the caller, not root.
  const user =
    process.getuid !== undefined && process.getgid !== undefined
      ? ['--user', `${String(process.getuid())}:${String(process.getgid())}`]
      : [];
  run('docker', [
    'run',
    '--rm',
    ...user,
    '-v',
    `${WORK_DIR}:/work`,
    '-v',
    `${CACHE_DIR}:/cache`,
    ...extraMounts.flatMap((mount) => ['-v', mount]),
    TRIVY_IMAGE,
    ...args,
    '--cache-dir',
    '/cache',
    '--quiet',
  ]);
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8')) as unknown;
}

function summarize(markdown: string): void {
  console.log(markdown);
  const summaryFile = process.env['GITHUB_STEP_SUMMARY'];
  if (summaryFile !== undefined && summaryFile !== '') appendFileSync(summaryFile, `${markdown}\n`);
}

/** OCI labels from the GitHub Actions run, when there is one; GHCR links the image to its repository. */
function ciLabels(version: string): string[] {
  const server = process.env['GITHUB_SERVER_URL'];
  const repository = process.env['GITHUB_REPOSITORY'];
  const revision = process.env['GITHUB_SHA'];
  const labels = [`org.opencontainers.image.version=${version}`];
  if (server !== undefined && repository !== undefined && /^[\w.-]+\/[\w.-]+$/.test(repository)) {
    labels.push(`org.opencontainers.image.source=${server}/${repository}`);
  }
  if (revision !== undefined && /^[0-9a-f]{40}$/.test(revision)) {
    labels.push(`org.opencontainers.image.revision=${revision}`);
  }
  return labels.flatMap((label) => ['--label', label]);
}

function scan(version: string): boolean {
  const { name: project } = readConfig(repoRoot);
  rmSync(WORK_DIR, { recursive: true, force: true });
  mkdirSync(WORK_DIR, { recursive: true });
  const services = releaseServices(repoRoot);
  if (services.length === 0) throw new Error('No service with a Dockerfile under services/');
  let passed = true;
  summarize(`## Container images (${version})\n`);
  for (const service of services) {
    const image = localImage(project, service, version);
    console.log(`\n== ${image}`);
    run('docker', [
      'build',
      '-f',
      path.join('services', service, 'Dockerfile'),
      '-t',
      image,
      ...ciLabels(version),
      '.',
    ]);
    const archive = `${service}.tar`;
    run('docker', ['save', '-o', path.join(WORK_DIR, archive), image]);
    trivy([
      'image',
      '--input',
      `/work/${archive}`,
      '--format',
      'cyclonedx',
      '--output',
      `/work/${service}.cdx.json`,
    ]);
    trivy([
      'image',
      '--input',
      `/work/${archive}`,
      '--scanners',
      'vuln',
      '--format',
      'json',
      '--output',
      `/work/${service}.trivy.json`,
    ]);
    rmSync(path.join(WORK_DIR, archive), { force: true });
    const gate = vulnerabilityGate(readJson(path.join(WORK_DIR, `${service}.trivy.json`)));
    summarize(gateSummary(image, gate));
    if (gate.failing.length > 0) passed = false;
  }
  return passed;
}

/** The gate must fail on the fixture SBOM: one npm package with a CRITICAL fixed in a later version. */
function selftest(): boolean {
  rmSync(WORK_DIR, { recursive: true, force: true });
  mkdirSync(WORK_DIR, { recursive: true });
  trivy(
    ['sbom', '/fixture/vulnerable.cdx.json', '--format', 'json', '--output', '/work/selftest.json'],
    [`${SELFTEST_DIR}:/fixture:ro`],
  );
  const gate = vulnerabilityGate(readJson(path.join(WORK_DIR, 'selftest.json')));
  console.log(gateSummary('selftest fixture', gate));
  return gate.failing.length > 0;
}

function push(version: string, owner: string): void {
  const { name: project } = readConfig(repoRoot);
  summarize(`## Pushed images (${version})\n`);
  for (const service of releaseServices(repoRoot)) {
    const local = localImage(project, service, version);
    const remote = registryImage(owner, project, service, version);
    run('docker', ['tag', local, remote]);
    run('docker', ['push', remote]);
    const digest = spawnSync(
      'docker',
      ['image', 'inspect', '--format', '{{json .RepoDigests}}', remote],
      {
        encoding: 'utf8',
      },
    ).stdout.trim();
    summarize(`- \`${remote}\`: ${digest}`);
  }
}

const packageSchema = z.object({ name: z.string(), version: z.string() });

/** Name and version of every workspace package (pnpm-workspace.yaml lists `<dir>/*` only). */
function workspaceVersions(): Map<string, string> {
  const versions = new Map<string, string>();
  for (const dir of ['apps', 'services', 'packages', 'examples', 'tooling']) {
    const full = path.join(repoRoot, dir);
    if (!existsSync(full)) continue;
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      const manifest = path.join(full, entry.name, 'package.json');
      if (!entry.isDirectory() || !existsSync(manifest)) continue;
      const { name, version } = packageSchema.parse(readJson(manifest));
      versions.set(name, version);
    }
  }
  return versions;
}

const VERSION_ARG = /^(?:ci|\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

function versionOption(value: string | undefined, required: boolean): string {
  if (value === undefined) {
    if (required) throw new Error('--version is required');
    return CI_VERSION;
  }
  if (!VERSION_ARG.test(value)) throw new Error(`Not a version: ${value}`);
  return value;
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { version: { type: 'string' }, owner: { type: 'string' } },
  });
  const [mode, tag] = positionals;
  if (mode === 'scan') {
    if (scan(versionOption(values.version, false))) {
      console.log('images:scan OK (no CRITICAL vulnerability with a fix)');
    } else {
      console.error('images:scan FAILED: CRITICAL vulnerabilities with a fix (see above)');
      process.exitCode = 1;
    }
  } else if (mode === 'selftest') {
    if (selftest()) {
      console.log('images:selftest OK (the gate fails on the fixture)');
    } else {
      console.error('images:selftest FAILED: the gate did not fail on the fixture');
      process.exitCode = 1;
    }
  } else if (mode === 'push') {
    if (values.owner === undefined) throw new Error('--owner is required');
    push(versionOption(values.version, true), values.owner);
  } else if (mode === 'check-tag' && tag !== undefined) {
    console.log(releaseVersion(tag, workspaceVersions()));
  } else {
    console.error(
      'Usage: images-cli.ts scan [--version <v>] | selftest | push --version <v> --owner <o> | check-tag <tag>',
    );
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
