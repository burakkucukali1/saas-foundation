// `pnpm check:deps`: enforces the dependency rules in .dependency-cruiser.mjs (docs/adr/0007).
import { checkDependencies } from './check-deps.ts';

const { ok, output } = checkDependencies();
console.log(output);
if (!ok) {
  console.error('check:deps failed: fix the imports above (rules: .dependency-cruiser.mjs).');
  process.exitCode = 1;
}
