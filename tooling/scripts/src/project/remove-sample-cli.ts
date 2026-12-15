// `pnpm project:remove-sample`: deletes the samples from a copied product (docs/adr/0003). The
// service template stays; `pnpm service:new` still creates services from it.
import { removeSamples } from './remove-sample.ts';
import { repoRoot } from './repo-root.ts';

try {
  const removed = removeSamples(repoRoot);
  if (removed.length === 0) {
    console.log('project:remove-sample: no samples left to remove');
  } else {
    console.log(`Removed:\n- ${removed.join('\n- ')}\n\nNext: pnpm install, then pnpm verify`);
  }
} catch (error) {
  console.error(
    `project:remove-sample failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
