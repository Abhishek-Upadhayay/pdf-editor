// Copies the runtime files of PDF.js and Tesseract.js into public/ so the
// app serves them from its own origin. Nothing is fetched from a CDN at
// runtime.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modules = join(root, 'node_modules');

function requireModule(name) {
  const path = join(modules, name);
  if (!existsSync(path)) {
    console.error(`${name} is not installed. Run \`npm install\` first.`);
    process.exit(1);
  }
  return path;
}

// ---------- PDF.js ----------

const pdfjs = requireModule('pdfjs-dist');
const pdfjsDest = join(root, 'public', 'pdfjs');
rmSync(pdfjsDest, { recursive: true, force: true });

// cmaps: CJK and other predefined encodings. standard_fonts: substitutes for
// non-embedded fonts. wasm: JPEG 2000 / JBIG2 decoders and color management.
// iccs: ICC profiles. QuickJS (PDF JavaScript) is left out: the app never runs
// scripts embedded in documents.
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(join(pdfjs, dir), join(pdfjsDest, dir), {
    recursive: true,
    filter: (path) => !/quickjs/i.test(path),
  });
}

// ---------- Tesseract.js (reading text in images) ----------

const tesseract = requireModule('tesseract.js');
const core = requireModule('tesseract.js-core');
const english = requireModule('@tesseract.js-data/eng');
const ocrDest = join(root, 'public', 'tesseract');
rmSync(ocrDest, { recursive: true, force: true });
mkdirSync(join(ocrDest, 'core'), { recursive: true });
mkdirSync(join(ocrDest, 'lang'), { recursive: true });

cpSync(join(tesseract, 'dist', 'worker.min.js'), join(ocrDest, 'worker.min.js'));
// The worker loads one of these, depending on the browser's WebAssembly
// SIMD support. Only the LSTM (neural network) engine is used.
for (const file of [
  'tesseract-core-lstm.wasm.js',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm.js',
]) {
  cpSync(join(core, file), join(ocrDest, 'core', file));
}
cpSync(join(english, '4.0.0_best_int', 'eng.traineddata.gz'), join(ocrDest, 'lang', 'eng.traineddata.gz'));

console.log('Copied PDF.js and Tesseract.js assets to public/');
