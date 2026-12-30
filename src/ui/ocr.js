import { imageDrawsOf } from '../pdf/edit-text.js';
import {
  boxToPixels,
  estimateColors,
  isTextImageCandidate,
  lineFromOcr,
  rgbToHex,
  screenOrientation,
  withPngResolution,
} from '../pdf/image-text.js';
import { languageForScript, languageName, orderForRecognition } from '../ocr/languages.js';
import { DEFAULT_FONT } from '../text.js';
import { inkExtents } from '../text/layout.js';
import { textFonts } from './fonts.js';

/**
 * Reads text in a page's images with Tesseract.js (OCR), in any of the
 * languages the app ships (119 by default; public/tesseract/languages.json
 * lists them). Everything runs on this device: the OCR engine, its WebAssembly
 * core and the language data are served by the app itself (see
 * scripts/prepare-assets.mjs) and downloaded by the browser only when used.
 * The browser keeps language data it downloaded, so each is fetched once.
 */

const MIN_CONFIDENCE = 55;
const MAX_LANGUAGES = 3;
// Tesseract reads best with text 20–40 px tall. Small images are enlarged,
// very large ones reduced, which also keeps recognition fast.
const SMALL_SIDE = 1500;
const LARGE_SIDE = 4000;

const base = () => new URL(`${import.meta.env.BASE_URL}tesseract/`, window.location.href).href;

let tesseractPromise = null;
const loadTesseract = () =>
  (tesseractPromise ??= import('tesseract.js/dist/tesseract.esm.min.js').then((module) => module.default));

let manifestPromise = null;

/**
 * The OCR languages this build has, and whether it can detect scripts.
 * @returns {Promise<{ languages: Array<{ code: string, size: number }>, scriptDetection: boolean }>}
 */
export function loadOcrManifest() {
  manifestPromise ??= fetch(`${base()}languages.json`)
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null)
    .then((manifest) => manifest ?? { languages: [{ code: 'eng', size: 0 }], scriptDetection: false });
  return manifestPromise;
}

let listener = null;

function workerOptions(Tesseract, extra = {}) {
  return {
    workerPath: `${base()}worker.min.js`,
    corePath: `${base()}core/`,
    langPath: `${base()}lang`,
    // Load the worker from its own URL (not a blob:), as the CSP requires.
    workerBlobURL: false,
    gzip: true,
    // The full engine build, which also detects scripts. Some language
    // models set options only it has; the smaller build warns about them.
    legacyCore: true,
    logger: (message) => listener?.(message),
    ...extra,
  };
}

// ---------- Workers ----------

let reader = null; // { worker, key }

/** The recognition worker, set up for these languages. */
async function readerFor(languages) {
  const Tesseract = await loadTesseract();
  const key = languages.join('+');
  if (!reader) {
    const worker = Tesseract.createWorker(languages, Tesseract.OEM.LSTM_ONLY, workerOptions(Tesseract));
    reader = { worker, key };
    worker.catch(() => {
      reader = null;
    });
  } else if (reader.key !== key) {
    const worker = await reader.worker;
    reader.key = key;
    await worker.reinitialize(languages, Tesseract.OEM.LSTM_ONLY);
  }
  return reader.worker;
}

let detectorPromise = null;

/** The worker that detects which script an image is written in. */
function detector() {
  detectorPromise ??= loadTesseract().then((Tesseract) =>
    Tesseract.createWorker('osd', Tesseract.OEM.TESSERACT_ONLY, workerOptions(Tesseract, { legacyLang: true })).then(
      async (worker) => {
        await worker.setParameters({ min_characters_to_try: '5' });
        return worker;
      },
    ),
  );
  detectorPromise.catch(() => {
    detectorPromise = null;
  });
  return detectorPromise;
}

// ---------- Images ----------

/** The image's pixels, turned the way it appears on screen and scaled for OCR. */
function canvasForOcr(pixels, orientation, boost = 1) {
  const source = document.createElement('canvas');
  source.width = pixels.width;
  source.height = pixels.height;
  source.getContext('2d').putImageData(pixels, 0, 0);

  const longest = Math.max(orientation.width, orientation.height);
  const base = longest < SMALL_SIDE ? Math.min(2, LARGE_SIDE / longest) : Math.min(1, LARGE_SIDE / longest);
  const scale = Math.min(base * boost, (LARGE_SIDE * 1.25) / longest);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(orientation.width * scale);
  canvas.height = Math.round(orientation.height * scale);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; // transparent areas read as paper
  context.fillRect(0, 0, canvas.width, canvas.height);
  const [cx, cy, rx, ry] = orientation.matrix;
  context.setTransform(cx * scale, cy * scale, rx * scale, ry * scale, orientation.offset[0] * scale, orientation.offset[1] * scale);
  context.drawImage(source, 0, 0);
  source.width = 0;
  source.height = 0;
  return { canvas, scale };
}

/** Lines of a Tesseract result. */
const linesOf = (data) => (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines));

const unscale = (box, scale) => ({ x0: box.x0 / scale, y0: box.y0 / scale, x1: box.x1 / scale, y1: box.y1 / scale });

/** How much confidently read text a result has: confidence × length, summed. */
export function readingScore(data) {
  return linesOf(data)
    .flatMap((line) => line.words ?? [])
    .reduce((n, word) => n + (word.confidence / 100) * [...word.text.trim()].length, 0);
}

/** The PNG Tesseract reads: the turned image, with its resolution recorded. */
async function encodeForOcr(pixels, orientation, draw, scaleBoost = 1) {
  const { canvas, scale } = canvasForOcr(pixels, orientation, scaleBoost);
  // The image's resolution as drawn on the page, which Tesseract uses to
  // judge text sizes.
  const widthInInches = Math.hypot(draw.ctm[0], draw.ctm[1]) / 72;
  const dpi = Math.round(Math.min(1200, Math.max(70, (pixels.width * scale) / widthInInches)));
  const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = 0;
  canvas.height = 0;
  return { image: withPngResolution(new Uint8Array(await png.arrayBuffer()), dpi), scale };
}

/** Scripts Tesseract finds in an image, tried at two resolutions. */
async function detectScripts(images) {
  const scripts = [];
  try {
    const worker = await detector();
    for (const image of images) {
      const { data } = await worker.detect(image);
      if (data.script && data.script !== 'Common' && !scripts.includes(data.script)) scripts.push(data.script);
    }
  } catch (error) {
    console.warn('Script detection failed', error);
  }
  return scripts;
}

/**
 * Sets of languages to try for "detect automatically", most likely first:
 * the languages of the scripts Tesseract detected, then the user's own,
 * each with English, which most documents mix in; and English alone.
 */
export function candidateSets(scripts, preferred, available) {
  const has = (code) => available.has(code);
  const singles = [];
  const add = (code) => {
    if (code && code !== 'eng' && has(code) && !singles.includes(code)) singles.push(code);
  };
  scripts.forEach((script) => add(languageForScript(script, preferred.filter(has))));
  preferred.forEach(add);
  const sets = singles.slice(0, 3).map((code) => orderForRecognition([code, 'eng'].filter(has)));
  if (has('eng')) sets.push(['eng']);
  return sets.length ? sets : [[...available][0]];
}

/**
 * Finds lines of text in the images on a page.
 * @param {object} options
 * @param {object} options.source - the source document
 * @param {number} options.sourceIndex
 * @param {number} options.rotation - the page's rotation as shown
 * @param {{ pixels: Function }} options.cleaner - see image-pixels.js
 * @param {'auto' | string[]} [options.languages] - "auto" or Tesseract codes
 * @param {string[]} [options.preferred] - the user's languages, for "auto"
 * @param {(fraction: number) => void} [options.onProgress]
 * @returns {Promise<{ lines: object[], languages: string[], detected: string[] }>}
 */
export async function findTextInImages({ source, sourceIndex, rotation, cleaner, languages = 'auto', preferred = [], onProgress }) {
  const manifest = await loadOcrManifest();
  const available = new Set(manifest.languages.map((l) => l.code));
  const fonts = await textFonts();
  const draws = imageDrawsOf(source.pdflibDoc.getPage(sourceIndex)).filter(isTextImageCandidate);
  const lines = [];
  const used = new Set();
  const detectedScripts = new Set();
  for (const [index, draw] of draws.entries()) {
    const pixels = await cleaner.pixels(source, sourceIndex, draw);
    const orientation = screenOrientation(draw, rotation);
    const { image, scale } = await encodeForOcr(pixels, orientation, draw);

    let sets;
    if (Array.isArray(languages) && languages.length) {
      sets = [orderForRecognition(languages.filter((code) => available.has(code))).slice(0, MAX_LANGUAGES)];
    } else {
      const images = [image];
      if (manifest.scriptDetection) images.push((await encodeForOcr(pixels, orientation, draw, 2)).image);
      const scripts = manifest.scriptDetection ? await detectScripts(images) : [];
      scripts.forEach((script) => detectedScripts.add(script));
      sets = candidateSets(scripts, preferred, available);
    }

    // Read with each set of languages and keep the reading with the most
    // confidently read text; the first set wins ties.
    let best = null;
    for (const [attempt, set] of sets.entries()) {
      listener = (message) => {
        if (message.status === 'recognizing text') onProgress?.((index + (attempt + message.progress) / sets.length) / draws.length);
      };
      const worker = await readerFor(set);
      const { data } = await worker.recognize(image, {}, { blocks: true, text: false });
      const score = readingScore(data);
      if (!best || score > best.score * 1.02) best = { data, score, set };
    }
    best.set.forEach((code) => used.add(code));

    for (const raw of linesOf(best.data)) {
      if (raw.confidence < MIN_CONFIDENCE || !/[\p{L}\p{N}]/u.test(raw.text)) continue;
      const text = raw.text.replace(/\s+/g, ' ').trim();
      const ink = await inkExtents(text, DEFAULT_FONT, fonts).catch(() => null);
      const line = lineFromOcr({ text, bbox: unscale(raw.bbox, scale), baseline: unscale(raw.baseline, scale) }, draw, orientation, ink);
      const rect = boxToPixels(line.box, pixels.width, pixels.height);
      const { ink: color } = estimateColors(pixels.data, pixels.width, pixels.height, rect);
      lines.push({ ...line, color: rgbToHex(color), id: `${draw.path.join('/')}#${lines.length}` });
    }
  }
  listener = null;
  onProgress?.(1);
  return { lines, languages: orderForRecognition([...used]), detected: [...detectedScripts] };
}

/** Whether a page has images that may contain text. */
export function hasTextImages(source, sourceIndex) {
  return imageDrawsOf(source.pdflibDoc.getPage(sourceIndex)).some(isTextImageCandidate);
}

/** "Hindi and English": English last, as the language mixed in. */
export function describeLanguages(codes) {
  const names = [...codes].sort((a, b) => (a === 'eng') - (b === 'eng')).map(languageName);
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export { MAX_LANGUAGES };
