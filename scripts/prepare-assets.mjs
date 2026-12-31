// Prepares the files the app serves from its own origin, so nothing is
// fetched from a CDN while the app runs:
//
// 1. From node_modules: PDF.js runtime files (CMaps, standard fonts, image
//    decoders) and the Tesseract.js OCR engine with its English data.
// 2. Downloaded once, then reused: OCR data for every other language,
//    Unicode fonts for writing text in any script, and Hindi word lists for
//    Hinglish typing. Every file is listed in scripts/assets.lock.json with
//    its size and SHA-256, and checked before it's used. Files the app
//    doesn't serve as they are go to node_modules/.cache, not public/.
// 3. Files the app reads at runtime: which OCR languages are available
//    (public/tesseract/languages.json), which characters each font covers
//    (public/fonts/fonts.json), and the Hindi word list
//    (public/hinglish/hi-words.tsv).
//
// Options (environment variables):
//   PDF_EDITOR_OCR_LANGUAGES=hin,ben   only these OCR languages; others are removed
//                                      from public/ (English is always included;
//                                      default: all)
//   PDF_EDITOR_OFFLINE=1               don't download; use what's already there
//   PDF_EDITOR_ASSET_MIRROR=https://…  fetch from a mirror of cdn.jsdelivr.net/npm
import 'regenerator-runtime/runtime.js';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fontkit from '@pdf-lib/fontkit';
import { HINDI_WORDS_LICENSE, buildHindiWords, readCounts, readWordfreq } from './hindi-words.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modules = join(root, 'node_modules');
const publicDir = join(root, 'public');
const cacheDir = join(modules, '.cache', 'pdf-editor-assets');
const onlyFonts = process.argv.includes('--fonts-only');

function requireModule(name) {
  const path = join(modules, name);
  if (!existsSync(path)) {
    console.error(`${name} is not installed. Run \`npm install\` first.`);
    process.exit(1);
  }
  return path;
}

/** Copies a file unless the destination already has the same size. */
function syncFile(from, to) {
  if (existsSync(to) && statSync(to).size === statSync(from).size) return;
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}

// ---------- 1. Files from node_modules ----------

if (!onlyFonts) {
  const pdfjs = requireModule('pdfjs-dist');
  const pdfjsDest = join(publicDir, 'pdfjs');
  rmSync(pdfjsDest, { recursive: true, force: true });
  // cmaps: CJK and other predefined encodings. standard_fonts: substitutes for
  // non-embedded fonts. wasm: JPEG 2000 / JBIG2 decoders and color management.
  // iccs: ICC profiles. QuickJS (PDF JavaScript) is left out: the app never
  // runs scripts embedded in documents.
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    cpSync(join(pdfjs, dir), join(pdfjsDest, dir), { recursive: true, filter: (path) => !/quickjs/i.test(path) });
  }

  const tesseract = requireModule('tesseract.js');
  const core = requireModule('tesseract.js-core');
  const ocrDest = join(publicDir, 'tesseract');
  syncFile(join(tesseract, 'dist', 'worker.min.js'), join(ocrDest, 'worker.min.js'));
  // The worker loads one build of the engine, depending on the browser's
  // WebAssembly SIMD support. These full builds read text and also detect
  // the script of an image.
  rmSync(join(ocrDest, 'core'), { recursive: true, force: true });
  for (const simd of ['', '-simd', '-relaxedsimd']) {
    const file = `tesseract-core${simd}.wasm.js`;
    syncFile(join(core, file), join(ocrDest, 'core', file));
  }
  const english = requireModule('@tesseract.js-data/eng');
  syncFile(join(english, '4.0.0_best_int', 'eng.traineddata.gz'), join(ocrDest, 'lang', 'eng.traineddata.gz'));
}

// ---------- 2. Downloads ----------

const lock = JSON.parse(readFileSync(join(root, 'scripts', 'assets.lock.json'), 'utf8'));
const ocrFilter = process.env.PDF_EDITOR_OCR_LANGUAGES?.split(',').map((s) => s.trim()).filter(Boolean);
const wanted = lock.entries.filter((entry) => {
  if (entry.group === 'hinglish') return !onlyFonts;
  if (entry.group === 'ocr') {
    if (onlyFonts) return false;
    // Script detection (osd) is needed for automatic language choice.
    return !ocrFilter || entry.id === 'osd' || ocrFilter.includes(entry.id);
  }
  return true;
});

if (ocrFilter && !onlyFonts) {
  const unknown = ocrFilter.filter((code) => code !== 'eng' && !lock.entries.some((e) => e.group === 'ocr' && e.id === code));
  if (unknown.length) {
    console.warn(`Unknown OCR languages in PDF_EDITOR_OCR_LANGUAGES: ${unknown.join(', ')}. The codes are listed in src/ocr/languages.js.`);
  }
  // public/ is copied into the build as it is, so languages left out are
  // removed from it.
  const unwanted = lock.entries.filter((e) => e.group === 'ocr' && !wanted.includes(e) && existsSync(join(publicDir, e.dest)));
  for (const entry of unwanted) rmSync(join(publicDir, entry.dest));
  if (unwanted.length) console.log(`Removed ${unwanted.length} OCR languages that PDF_EDITOR_OCR_LANGUAGES leaves out.`);
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('base64');
const pathOf = (entry) => join(entry.cache ? cacheDir : publicDir, entry.dest);
const present = (entry) => {
  const path = pathOf(entry);
  return existsSync(path) && statSync(path).size === entry.size;
};

async function download(entry) {
  const url = process.env.PDF_EDITOR_ASSET_MIRROR
    ? entry.url.replace('https://cdn.jsdelivr.net/npm', process.env.PDF_EDITOR_ASSET_MIRROR.replace(/\/$/, ''))
    : entry.url;
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256) {
        throw new Error('the file does not match its checksum in assets.lock.json');
      }
      const path = pathOf(entry);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.part`, bytes);
      renameSync(`${path}.part`, path);
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
  throw lastError;
}

const missing = wanted.filter((entry) => !present(entry));
const failed = [];
if (missing.length && process.env.PDF_EDITOR_OFFLINE) {
  console.warn(`Offline: ${missing.length} language, font and word list files are missing and won't be downloaded.`);
} else if (missing.length) {
  const totalMb = missing.reduce((n, e) => n + e.size, 0) / 1e6;
  console.log(`Downloading ${missing.length} language, font and word list files (${totalMb.toFixed(0)} MB). This happens once.`);
  let done = 0;
  let doneBytes = 0;
  const queue = [...missing];
  const report = () => {
    const line = `  ${done}/${missing.length} files, ${(doneBytes / 1e6).toFixed(0)}/${totalMb.toFixed(0)} MB`;
    if (process.stdout.isTTY) process.stdout.write(`\r${line}`);
    else if (done % 25 === 0 || done === missing.length) console.log(line);
  };
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      try {
        await download(entry);
      } catch (error) {
        failed.push(`${entry.dest}: ${error.message}`);
      }
      done += 1;
      doneBytes += entry.size;
      report();
    }
  }));
  if (process.stdout.isTTY) process.stdout.write('\n');
  if (failed.length) {
    console.warn(`Couldn't download ${failed.length} files; the editor works without them:\n  ${failed.join('\n  ')}`);
  }
}

// ---------- 3. Manifests ----------

if (!onlyFonts) {
  const languages = [{ code: 'eng', size: statSync(join(publicDir, 'tesseract/lang/eng.traineddata.gz')).size }];
  for (const entry of wanted) {
    if (entry.group === 'ocr' && entry.id !== 'osd' && present(entry)) languages.push({ code: entry.id, size: entry.size });
  }
  writeFileSync(
    join(publicDir, 'tesseract', 'languages.json'),
    `${JSON.stringify({ languages, scriptDetection: present(lock.entries.find((e) => e.id === 'osd')) })}\n`,
  );
}

/** Sorted code points as "start-end" hex ranges, comma-separated. */
function toRanges(codePoints) {
  const sorted = [...new Set(codePoints)].sort((a, b) => a - b);
  const ranges = [];
  for (const cp of sorted) {
    const last = ranges.at(-1);
    if (last && cp === last[1] + 1) last[1] = cp;
    else ranges.push([cp, cp]);
  }
  return ranges.map(([a, b]) => (a === b ? a.toString(16) : `${a.toString(16)}-${b.toString(16)}`)).join(',');
}

/** Characters a font can draw: no controls, and glyphs that decode. */
function coverage(font) {
  return font.characterSet.filter((cp) => {
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return false;
    try {
      const glyph = font.glyphForCodePoint(cp);
      return glyph.id !== 0 && Number.isFinite(glyph.advanceWidth) && glyph.bbox !== undefined;
    } catch {
      return false;
    }
  });
}

// The text font families. Each is drawn on screen with its Latin font, which
// has the same character widths as the matching standard PDF font.
const FAMILIES = {
  sans: { latin: 'latin-sans', standard: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'] },
  serif: { latin: 'latin-serif', standard: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'] },
  mono: { latin: 'latin-mono', standard: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'] },
};
const STYLES = [
  ['regular', 400, 'normal'],
  ['bold', 700, 'normal'],
  ['italic', 400, 'italic'],
  ['boldItalic', 700, 'italic'],
];
// Scripts other fonts don't cover, in the order they're tried. Symbols come
// before the large Chinese, Japanese and Korean fonts, so a check mark
// doesn't download one of those; CJK punctuation comes before Mongolian,
// whose font has some of it too.
const FALLBACK_ORDER = ['Deva', 'Beng', 'Guru', 'Gujr', 'Orya', 'Taml', 'Telu', 'Knda', 'Mlym', 'Sinh', 'Arab',
  'Thai', 'Laoo', 'Khmr', 'Mymr', 'Tibt', 'Ethi', 'Armn', 'Geor', 'Syrc', 'Thaa', 'Cher', 'Cans', 'Zsym',
  'Hans', 'Jpan', 'Hant', 'Kore', 'Mong'];

const fontEntries = lock.entries.filter((entry) => entry.group === 'font' && present(entry));
const fontsManifestPath = join(publicDir, 'fonts', 'fonts.json');
const fingerprint = sha256(['v3', ...fontEntries.map((e) => `${e.dest}:${e.sha256}`)].join('\n'));
let previous = null;
try {
  previous = JSON.parse(readFileSync(fontsManifestPath, 'utf8'));
} catch {
  // first run
}
if (previous?.fingerprint !== fingerprint) {
  const { Encodings, Font: StandardFont } = await import('@pdf-lib/standard-fonts');
  const winAnsi = Object.entries(Encodings.WinAnsi.unicodeMappings)
    .map(([cp, [, glyphName]]) => [Number(cp), glyphName])
    .filter(([cp]) => cp >= 0x20);
  const load = (entry) => fontkit.create(readFileSync(join(publicDir, entry.dest)));
  const find = (role, weight, style) => fontEntries.find((e) => e.role === role && e.weight === weight && e.style === style);

  const latin = {};
  const everyLatinFile = [];
  for (const [family, { latin: role, standard }] of Object.entries(FAMILIES)) {
    latin[family] = {};
    STYLES.forEach(([key, weight, style], index) => {
      const entry = find(role, weight, style);
      if (!entry) return;
      const font = load(entry);
      const covered = coverage(font);
      everyLatinFile.push(new Set(covered));
      // Characters the standard PDF font draws exactly as wide as the screen
      // font does. Others are embedded from the screen font itself.
      const afm = StandardFont.load(standard[index]);
      const has = new Set(covered);
      const standardSet = winAnsi
        .filter(([cp, glyphName]) => {
          if (!has.has(cp)) return false;
          const screen = (font.glyphForCodePoint(cp).advanceWidth * 1000) / font.unitsPerEm;
          return Math.abs(screen - afm.getWidthOfGlyph(glyphName)) < 0.5;
        })
        .map(([cp]) => cp);
      latin[family][key] = {
        file: entry.dest.replace(/^fonts\//, ''),
        standard: standard[index],
        ranges: toRanges(covered),
        standardRanges: toRanges(standardSet),
        ascent: font.hhea.ascent / font.unitsPerEm,
        descent: -font.hhea.descent / font.unitsPerEm,
      };
    });
  }

  // Each character goes to exactly one fallback font: the first one, in
  // FALLBACK_ORDER, that has it in every weight it comes in. Characters every
  // Latin font has never reach a fallback.
  const inEveryLatin = (cp) => everyLatinFile.length > 0 && everyLatinFile.every((set) => set.has(cp));
  const taken = new Set();
  const fallback = [];
  for (const role of FALLBACK_ORDER) {
    const regular = find(role, 400, 'normal');
    if (!regular) continue;
    const bold = find(role, 700, 'normal');
    let covered = coverage(load(regular));
    if (bold) {
      const boldSet = new Set(coverage(load(bold)));
      covered = covered.filter((cp) => boldSet.has(cp));
    }
    const mine = covered.filter((cp) => !taken.has(cp) && !inEveryLatin(cp));
    mine.forEach((cp) => taken.add(cp));
    if (mine.length === 0) continue;
    fallback.push({
      role,
      family: regular.family,
      files: { regular: regular.dest.replace(/^fonts\//, ''), ...(bold ? { bold: bold.dest.replace(/^fonts\//, '') } : {}) },
      ranges: toRanges(mine),
    });
  }
  mkdirSync(dirname(fontsManifestPath), { recursive: true });
  writeFileSync(fontsManifestPath, `${JSON.stringify({ fingerprint, latin, fallback })}\n`);
}

// The Hindi word list for Hinglish typing, from the two frequency lists.
let hindiWords = 0;
if (!onlyFonts) {
  const sources = lock.entries.filter((entry) => entry.group === 'hinglish');
  const out = join(publicDir, 'hinglish', 'hi-words.tsv');
  const stamp = `# hi-words v1 ${sha256(sources.map((e) => e.sha256).join('\n'))}`;
  const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
  if (sources.every(present) && !current.startsWith(`${stamp}\n`)) {
    const [wordfreq, subtitles] = sources.map((entry) => readFileSync(pathOf(entry)));
    const list = buildHindiWords(readWordfreq(wordfreq), readCounts(subtitles.toString('utf8')));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${stamp}\n${list}\n`);
    writeFileSync(join(publicDir, 'hinglish', 'LICENSE.txt'), HINDI_WORDS_LICENSE);
  }
  if (existsSync(out)) hindiWords = readFileSync(out, 'utf8').split('\n').filter((line) => line.includes('\t')).length;
}

const ocrCount = onlyFonts ? 0 : JSON.parse(readFileSync(join(publicDir, 'tesseract', 'languages.json'), 'utf8')).languages.length;
const words = hindiWords ? `, ${hindiWords.toLocaleString('en-US')} Hindi words` : '';
console.log(`Assets ready: ${onlyFonts ? '' : `${ocrCount} OCR languages, `}${fontEntries.length} font files${words}.`);
