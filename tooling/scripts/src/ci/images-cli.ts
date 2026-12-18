// Container images of the platform services (docs/adr/0018):
//   `pnpm images:scan [--version <v>]`        builds every service image, writes its SBOM (CycloneDX)
//                                              and Trivy report to .tmp/images, applies the gate
//   `pnpm images:selftest`                     proves the gate fails on a known CRITICAL with a fix
//   `pnpm images:push --version <v> --owner <o>` pushes the scanned images to GHCR (release only;
//                                              `docker login ghcr.io` must have run)
//   `pnpm release:check-tag <tag>`             prints the version a release tag stands for, or fails
// Trivy runs from a pinned image, locally as in CI, like gitleaks (docs/adr/0018).
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readConfig } from '../project/names.ts';
import { repoRoot } from '../project/repo-root.ts';
import {
  imageVersion,
  localImage,
  publishedState,
  registryImage,
  releaseServices,
} from './images.ts';
import { releaseVersion, workspaceVersions } from './release.ts';
import {
  type GateResult,
  gateSummary,
  imagesPassed,
  vulnerabilityGate,
} from './vulnerability-gate.ts';

// v0.77.0 (2026-12-01), the multi-platform index; signed by Trivy's release workflow at that tag
// (checked with cosign). Not from Docker Hub, and not one of the releases compromised in March 2026
// (GHSA-69fq-xp46-6x23).
const TRIVY_IMAGE =
  'ghcr.io/aquasecurity/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36';

const WORK_DIR = path.join(repoRoot, '.tmp', 'images');
const CACHE_DIR = path.join(repoRoot, '.tmp', 'trivy-cache');
const SELFTEST_DIR = path.join(repoRoot, 'tooling', 'scripts', 'test', 'fixtures', 'image-scan');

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
    // The scanner needs no Docker socket, no capabilities and no privilege escalation.
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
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
  if (
    server !== undefined &&
    /^https:\/\/[\w.-]+$/.test(server) &&
    repository !== undefined &&
    /^[\w.-]+\/[\w.-]+$/.test(repository)
  ) {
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
  const gates: GateResult[] = [];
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
    gates.push(gate);
  }
  return imagesPassed(gates);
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
  return gate.failing.some((finding) => finding.id === 'CVE-2021-44906');
}

function push(version: string, owner: string): void {
  const { name: project } = readConfig(repoRoot);
  const services = releaseServices(repoRoot);
  const images = services.map((service) => ({
    local: localImage(project, service, version),
    remote: registryImage(owner, project, service, version),
  }));
  // A version is published once: a re-pushed tag must not silently replace released images.
  for (const { remote } of images) {
    const existing = spawnSync('docker', ['manifest', 'inspect', remote], {
      encoding: 'utf8',
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    if (publishedState(existing.status, existing.stderr) === 'published') {
      throw new Error(`${remote} is already published`);
    }
  }
  summarize(`## Pushed images (${version})\n`);
  for (const { local, remote } of images) {
    run('docker', ['tag', local, remote]);
    run('docker', ['push', remote]);
    const inspected = spawnSync(
      'docker',
      ['image', 'inspect', '--format', '{{json .RepoDigests}}', remote],
      { encoding: 'utf8' },
    );
    if (inspected.status !== 0) throw new Error(`Could not read the digest of ${remote}`);
    summarize(`- \`${remote}\`: ${inspected.stdout.trim()}`);
  }
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { version: { type: 'string' }, owner: { type: 'string' } },
  });
  const [mode, tag] = positionals;
  if (mode === 'scan') {
    if (scan(imageVersion(values.version, 'scan'))) {
      console.log('images:scan OK (no CRITICAL vulnerability with a fix)');
    } else {
      console.error(
        'images:scan FAILED: a CRITICAL vulnerability with a fix, or an image without a detected OS (see above)',
      );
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
    push(imageVersion(values.version, 'push'), values.owner);
  } else if (mode === 'check-tag' && tag !== undefined) {
    console.log(releaseVersion(tag, workspaceVersions(repoRoot)));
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
