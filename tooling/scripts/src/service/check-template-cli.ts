// `pnpm check:template`: examples/sample must be exactly the service template rendered for "sample",
// so that the sample's tests cover the template. Skipped when the sample was deleted (docs/adr/0003).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../project/repo-root.ts';
import { SAMPLE, templateDrift, workspaceVersion } from './template.ts';

const sampleDir = path.join(repoRoot, SAMPLE.location, SAMPLE.name);
if (!existsSync(sampleDir)) {
  console.log(`check:template skipped: ${SAMPLE.location}/${SAMPLE.name} does not exist`);
} else {
  const problems = templateDrift(repoRoot, { ...SAMPLE, version: workspaceVersion(repoRoot) });
  if (problems.length > 0) {
    console.error(
      `check:template: ${SAMPLE.location}/${SAMPLE.name} and tooling/service-template differ. ` +
        `Change both the same way (the sample is the template rendered for "${SAMPLE.name}"):\n- ${problems.join('\n- ')}`,
    );
    process.exitCode = 1;
  } else {
    console.log('check:template OK');
  }
}
