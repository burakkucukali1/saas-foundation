// Checks GitHub Actions workflows: top-level least-privilege permissions, and every `uses:` pinned by SHA.
import { parse } from 'yaml';

const SHA_PINNED_ACTION = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
const DIGEST_PINNED_DOCKER = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

export function isPinned(uses: string): boolean {
  return uses.startsWith('./') || SHA_PINNED_ACTION.test(uses) || DIGEST_PINNED_DOCKER.test(uses);
}

function collectUses(node: unknown, found: string[]): void {
  if (Array.isArray(node)) {
    for (const item of node) collectUses(item, found);
  } else if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'uses' && typeof value === 'string') found.push(value);
      else collectUses(value, found);
    }
  }
}

/** Problems in one workflow file's YAML text. Empty means the workflow passes. */
export function checkWorkflow(fileName: string, text: string): string[] {
  const workflow = parse(text) as unknown;
  if (typeof workflow !== 'object' || workflow === null) return [`${fileName}: not a YAML mapping`];
  const problems: string[] = [];
  const permissions = (workflow as Record<string, unknown>)['permissions'];
  if (permissions === undefined) {
    problems.push(
      `${fileName}: missing top-level "permissions" (set least privilege, e.g. contents: read)`,
    );
  } else if (permissions === 'write-all') {
    problems.push(`${fileName}: top-level "permissions: write-all" is not allowed`);
  }
  const uses: string[] = [];
  collectUses(workflow, uses);
  for (const reference of uses) {
    if (!isPinned(reference)) {
      problems.push(
        `${fileName}: "${reference}" must be pinned to a full commit SHA (or image digest)`,
      );
    }
  }
  return problems;
}
