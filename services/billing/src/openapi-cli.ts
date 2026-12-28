// `pnpm openapi`: writes openapi.json from the operations. A unit test fails while the committed file
// is out of date.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { openApiDocument } from './presentation/http/app.ts';

const OPENAPI_FILE = path.join(import.meta.dirname, '..', 'openapi.json');

writeFileSync(OPENAPI_FILE, `${JSON.stringify(openApiDocument(), null, 2)}\n`);
process.stdout.write(`Wrote ${OPENAPI_FILE}\n`);
