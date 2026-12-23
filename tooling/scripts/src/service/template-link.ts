// Editor support for tooling/service-template (docs/adr/0022). The template is not a workspace
// package (docs/adr/0007), so pnpm gives it no node_modules and an editor cannot resolve its
// `extends` or its imports. This links the template's node_modules to the sample's: the sample is
// the template rendered for `sample` (`pnpm check:template`), so its dependencies are the template's.
// The link has its own .gitignore line (`node_modules/` matches folders only, not a symlink), and
// the renderer, `pnpm check:template`, `pnpm copy:drill` and the image builds skip it.
// Node built-ins only.
import { existsSync, lstatSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { SAMPLE, TEMPLATE_DIR } from './template.ts';

/** The folder whose dependencies the template borrows: the template rendered for `sample`. */
export const SAMPLE_DIR = `${SAMPLE.location}/${SAMPLE.name}`;

/** The link, relative to the repository root (ignored by its own line in .gitignore). */
export const TEMPLATE_MODULES = `${TEMPLATE_DIR}/node_modules`;

export type TemplateLinkResult = 'created' | 'replaced' | 'unchanged';

/** The link's file status without following it; undefined when nothing is there. */
function linkStatus(link: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(link);
  } catch {
    return undefined;
  }
}

/**
 * Makes `<template>/node_modules` a link to `<sample>/node_modules`: a directory junction on Windows
 * (no administrator rights needed), a relative symlink elsewhere. Replaces a link that points
 * elsewhere or nowhere; refuses a real folder, which it would otherwise delete.
 */
export function linkTemplateModules(root: string): TemplateLinkResult {
  const templateDir = path.join(root, TEMPLATE_DIR);
  const target = path.join(root, SAMPLE_DIR, 'node_modules');
  const link = path.join(root, TEMPLATE_MODULES);
  if (!existsSync(templateDir)) throw new Error(`${TEMPLATE_DIR} does not exist`);
  if (!existsSync(target)) {
    throw new Error(
      existsSync(path.join(root, SAMPLE_DIR))
        ? `${SAMPLE_DIR}/node_modules does not exist: run pnpm install first`
        : `${SAMPLE_DIR} was removed (pnpm project:remove-sample), so there are no dependencies to link; the template is still checked by pnpm copy:drill`,
    );
  }

  const existing = linkStatus(link);
  if (existing !== undefined && !existing.isSymbolicLink()) {
    throw new Error(
      `${TEMPLATE_MODULES} is a real folder, not a link; remove it yourself if it is not needed`,
    );
  }
  if (existing !== undefined && path.resolve(templateDir, readlinkSync(link)) === target) {
    return 'unchanged';
  }
  // Without `recursive`, rmSync removes the link itself and never what it points to.
  if (existing !== undefined) rmSync(link);

  if (process.platform === 'win32') symlinkSync(target, link, 'junction');
  else symlinkSync(path.relative(templateDir, target), link, 'dir');
  return existing === undefined ? 'created' : 'replaced';
}

/**
 * Removes the link, if there is one, for `pnpm project:remove-sample`: without the sample it would
 * point nowhere. Leaves a real folder alone. Returns whether it removed a link.
 */
export function unlinkTemplateModules(root: string): boolean {
  const link = path.join(root, TEMPLATE_MODULES);
  if (linkStatus(link)?.isSymbolicLink() !== true) return false;
  rmSync(link);
  return true;
}
