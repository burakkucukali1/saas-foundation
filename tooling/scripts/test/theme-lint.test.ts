import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// The theme rule (tooling/eslint-config/theme-rule.js) only guards the files its packages switch it
// on for: these tests read each package's real ESLint config, as `pnpm lint` does there, so dropping
// `themeConfig` from one, or narrowing its globs, fails here (docs/adr/0016).
const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const RULE = 'theme/no-literal-styles';

async function severityFor(packageDir: string, file: string): Promise<unknown> {
  const cwd = path.join(REPO_ROOT, packageDir);
  const config: unknown = await new ESLint({ cwd }).calculateConfigForFile(path.join(cwd, file));
  const rules =
    typeof config === 'object' && config !== null && 'rules' in config ? config.rules : undefined;
  if (typeof rules !== 'object' || rules === null) return undefined;
  const entry: unknown = Object.entries(rules).find(([name]) => name === RULE)?.[1];
  return Array.isArray(entry) ? entry[0] : entry;
}

describe('the theme lint rule', () => {
  it.each([
    ['packages/ui', 'src/button.tsx'],
    ['packages/ui', 'src/cn.ts'],
    ['packages/web-core', 'src/tenant-switcher.tsx'],
    ['apps/web', 'src/app/page.tsx'],
    ['apps/web', 'src/app/t/[tenantSlug]/roles-panel.tsx'],
  ])('is an error in %s for %s', async (packageDir, file) => {
    expect(await severityFor(packageDir, file)).toBe(2);
  });

  it('is off outside the themed files, so the check above can tell the difference', async () => {
    expect(await severityFor('apps/web', 'src/server/csp.ts')).toBeUndefined();
  });
});
