// `pnpm template:link`: lets an editor resolve tooling/service-template (docs/adr/0022). Run it once
// after `pnpm install`; it changes no tracked file and nothing that `pnpm service:new` generates.
import { repoRoot } from '../project/repo-root.ts';
import { linkTemplateModules, SAMPLE_DIR } from './template-link.ts';
import { TEMPLATE_DIR } from './template.ts';

try {
  const result = linkTemplateModules(repoRoot);
  const what = { created: 'Linked', replaced: 'Re-linked', unchanged: 'Already linked:' }[result];
  console.log(
    `${what} ${TEMPLATE_DIR}/node_modules -> ${SAMPLE_DIR}/node_modules. Restart the editor's TypeScript server to pick it up.`,
  );
} catch (error) {
  console.error(`template:link failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
