// Copies the PDF.js runtime assets into public/pdfjs/ so the app serves them
// from its own origin. Nothing is fetched from a CDN at runtime.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'pdfjs-dist');
const dest = join(root, 'public', 'pdfjs');

if (!existsSync(src)) {
  console.error('pdfjs-dist is not installed. Run `npm install` first.');
  process.exit(1);
}

rmSync(dest, { recursive: true, force: true });

// cmaps: CJK and other predefined encodings. standard_fonts: substitutes for
// non-embedded fonts. wasm: JPEG 2000 / JBIG2 decoders and color management.
// iccs: ICC profiles. QuickJS (PDF JavaScript) is left out: the app never runs
// scripts embedded in documents.
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(join(src, dir), join(dest, dir), {
    recursive: true,
    filter: (path) => !/quickjs/i.test(path),
  });
}
console.log('Copied PDF.js assets to public/pdfjs/');
