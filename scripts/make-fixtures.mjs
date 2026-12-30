// Writes sample files to fixtures/ for trying the editor by hand.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  makeEncryptedPdf,
  makeLabelledPdf,
  makeMixedPdf,
  makeSignaturePng,
} from '../test/fixtures.js';
import { ARABIC_SCAN_LINES, HINDI_SCAN_LINES, makeScannedPdf } from '../test/image-fixtures.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'fixtures');
mkdirSync(out, { recursive: true });

const files = {
  'sample-letter.pdf': await makeLabelledPdf({ pages: 4, prefix: 'Page' }),
  'sample-appendix.pdf': await makeLabelledPdf({ pages: 2, prefix: 'Appendix' }),
  'sample-mixed.pdf': await makeMixedPdf(),
  'sample-scan.pdf': await makeScannedPdf({ format: 'jpeg' }),
  'encrypted.pdf': await makeEncryptedPdf(),
  'not-a-pdf.pdf': new TextEncoder().encode('This is a text file with a .pdf name.\n'),
  'signature.png': makeSignaturePng(),
};

// Scans in other scripts are drawn with the fonts scripts/prepare-assets.mjs
// downloads (run `npm run dev` or `npm run build` once first).
if (existsSync(join(root, 'public', 'fonts', 'NotoSansDevanagari-Regular.ttf'))) {
  files['sample-scan-hindi.pdf'] = await makeScannedPdf({ format: 'jpeg', lines: HINDI_SCAN_LINES, script: 'hindi' });
}
if (existsSync(join(root, 'public', 'fonts', 'NotoSansArabic-Regular.ttf'))) {
  files['sample-scan-arabic.pdf'] = await makeScannedPdf({ lines: ARABIC_SCAN_LINES, script: 'arabic' });
}

for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(join(out, name), bytes);
  console.log(`fixtures/${name}`);
}
