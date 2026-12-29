// Writes sample files to fixtures/ for trying the editor by hand.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  makeEncryptedPdf,
  makeLabelledPdf,
  makeMixedPdf,
  makeSignaturePng,
} from '../test/fixtures.js';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
mkdirSync(out, { recursive: true });

const files = {
  'sample-letter.pdf': await makeLabelledPdf({ pages: 4, prefix: 'Page' }),
  'sample-appendix.pdf': await makeLabelledPdf({ pages: 2, prefix: 'Appendix' }),
  'sample-mixed.pdf': await makeMixedPdf(),
  'encrypted.pdf': await makeEncryptedPdf(),
  'not-a-pdf.pdf': new TextEncoder().encode('This is a text file with a .pdf name.\n'),
  'signature.png': makeSignaturePng(),
};

for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(join(out, name), bytes);
  console.log(`fixtures/${name}`);
}
