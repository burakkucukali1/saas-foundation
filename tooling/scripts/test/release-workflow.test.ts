// The release path's order and permissions (docs/adr/0018): nothing is pushed before the gate, the
// writes stay in their two jobs, and CI runs the same gate on every pull request.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const WORKFLOWS = path.resolve(import.meta.dirname, '..', '..', '..', '.github', 'workflows');

const stepSchema = z.object({
  name: z.string().optional(),
  run: z.string().optional(),
  uses: z.string().optional(),
  if: z.string().optional(),
  'continue-on-error': z.unknown().optional(),
});
const jobSchema = z.object({
  permissions: z.unknown().optional(),
  needs: z.unknown().optional(),
  if: z.string().optional(),
  'continue-on-error': z.unknown().optional(),
  steps: z.array(stepSchema),
});
const workflowSchema = z.object({
  on: z.unknown(),
  permissions: z.unknown(),
  jobs: z.record(z.string(), jobSchema),
});

function workflow(file: string): z.infer<typeof workflowSchema> {
  return workflowSchema.parse(parse(readFileSync(path.join(WORKFLOWS, file), 'utf8')) as unknown);
}

/** Index of the first step whose command contains `text`; fails the test when there is none. */
function stepIndex(steps: readonly z.infer<typeof stepSchema>[], text: string): number {
  const index = steps.findIndex((step) => step.run?.includes(text) === true);
  expect(index, `a step running "${text}"`).toBeGreaterThanOrEqual(0);
  return index;
}

describe('release.yml', () => {
  const release = workflow('release.yml');
  const images = release.jobs['images'];
  const githubRelease = release.jobs['github-release'];

  it('runs only for pushed version tags, read-only at the top level', () => {
    expect(release.on).toEqual({ push: { tags: ['v*.*.*'] } });
    expect(release.permissions).toEqual({ contents: 'read' });
    expect(Object.keys(release.jobs).sort()).toEqual(['github-release', 'images']);
  });

  it('gives each job exactly the write it needs', () => {
    expect(images?.permissions).toEqual({ contents: 'read', packages: 'write' });
    expect(githubRelease?.permissions).toEqual({ contents: 'write' });
    expect(githubRelease?.needs).toBe('images');
  });

  it('checks the commit and the tag, then gates, and only then logs in and pushes', () => {
    const steps = images?.steps ?? [];
    const onMain = stepIndex(steps, 'git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
    const tag = stepIndex(steps, 'pnpm --silent release:check-tag "$GITHUB_REF_NAME"');
    const selftest = stepIndex(steps, 'pnpm images:selftest');
    const scan = stepIndex(steps, 'pnpm images:scan --version');
    const login = stepIndex(steps, 'docker login ghcr.io');
    const push = stepIndex(steps, 'pnpm images:push');
    const install = stepIndex(steps, 'pnpm install --frozen-lockfile');
    expect(onMain).toBeLessThan(install);
    expect([onMain, tag, selftest, scan, login, push]).toEqual(
      [onMain, tag, selftest, scan, login, push].sort((a, b) => a - b),
    );
    expect(login).toBeGreaterThan(scan);
  });

  it('lets no step or job of the release carry on after a failure', () => {
    for (const job of Object.values(release.jobs)) {
      expect(job['continue-on-error']).toBeUndefined();
      expect(job.if).toBeUndefined();
      for (const step of job.steps) {
        expect(step['continue-on-error'], step.name ?? step.run).toBeUndefined();
        // Only the logout runs after a failure.
        if (step.if !== undefined) expect(step.run).toContain('docker logout ghcr.io');
      }
    }
  });

  it('restores no dependency cache in a job that can publish', () => {
    for (const job of Object.values(release.jobs)) {
      for (const step of job.steps) {
        expect(JSON.stringify(step), step.name ?? step.uses).not.toMatch(/"cache"/);
        expect(step.uses ?? '', step.name).not.toMatch(/\/cache(\/[\w-]+)?@/);
      }
    }
  });
});

describe('ci.yml', () => {
  const ci = workflow('ci.yml');

  it('runs the image gate and its selftest on every pull request, without write permissions', () => {
    expect(ci.on).toMatchObject({ pull_request: null });
    expect(ci.permissions).toEqual({ contents: 'read' });
    const images = ci.jobs['images'];
    expect(images?.permissions).toBeUndefined();
    expect(images?.if).toBeUndefined();
    const steps = images?.steps ?? [];
    expect(stepIndex(steps, 'pnpm images:selftest')).toBeLessThan(
      stepIndex(steps, 'pnpm images:scan'),
    );
    for (const step of steps) expect(step['continue-on-error']).toBeUndefined();
  });
});
