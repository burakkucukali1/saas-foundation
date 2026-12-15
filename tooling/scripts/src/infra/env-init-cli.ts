// `pnpm env:init`: creates the local .env from .env.example with generated values (never printed).
import path from 'node:path';
import { repoRoot } from '../project/repo-root.ts';
import { initEnvFile } from './env-file.ts';

const result = initEnvFile(path.join(repoRoot, '.env.example'), path.join(repoRoot, '.env'));
if (result.created) {
  console.log(`Created .env with ${result.addedKeys.length} keys (values generated, not shown).`);
} else if (result.addedKeys.length > 0) {
  console.log(`Kept existing .env values; added: ${result.addedKeys.join(', ')}`);
} else {
  console.log('.env is up to date; nothing changed.');
}
