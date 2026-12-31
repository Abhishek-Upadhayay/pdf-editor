import { imageDrawsOf } from '../pdf/edit-text.js';
import {
  boxToPixels,
  estimateColors,
  hasRule,
  isTextImageCandidate,
  lineFromOcr,
  measureInk,
  rgbToHex,
  screenOrientation,
  withPngResolution,
} from '../pdf/image-text.js';
import { languageForScript, languageName, orderForRecognition } from '../ocr/languages.js';
import { isVerticalLine, linesOf, ocrScale, readingScore, splitLine, turnFromDetection } from '../ocr/results.js';
import { matchStyles } from '../ocr/font-match.js';
import { DEFAULT_FONT, fontName } from '../text.js';
import { inkExtents } from '../text/layout.js';
import { createFontRenderer } from './font-render.js';
import { textFonts } from './fonts.js';

let fontRenderer = null;
const renderer = () => (fontRenderer ??= createFontRenderer());

/**
 * Reads text in a page's images with Tesseract.js (OCR), in any of the
 * languages the app ships (119 by default; public/tesseract/languages.json
 * lists them). Everything runs on this device: the OCR engine, its WebAssembly
 * core and the language data are served by the app itself (see
 * scripts/prepare-assets.mjs) and downloaded by the browser only when used.
 * The browser keeps language data it downloaded, so each is fetched once.
 */

// Lines read less confidently than this are left out. On test scans, some
// Hindi lines read exactly scored only 45 to 55; handwriting scored below 40.
const MIN_CONFIDENCE = 40;
const MAX_LANGUAGES = 3;
// Tesseract's automatic page layout: columns, headings and tables. (The
// API's default reads the whole image as one block, which loses tables.)
// Text is read left to right only; sideways images are turned upright first.
const PAGE_LAYOUT = { tessedit_pageseg_mode: '3', textord_tabfind_vertical_text: '0' };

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
    const worker = Tesseract.createWorker(languages, Tesseract.OEM.LSTM_ONLY, workerOptions(Tesseract)).then(async (created) => {
      await created.setParameters(PAGE_LAYOUT);
      return created;
    });
    reader = { worker, key };
    worker.catch(() => {
      reader = null;
    });
  } else if (reader.key !== key) {
    const worker = await reader.worker;
    reader.key = key;
    await worker.reinitialize(languages, Tesseract.OEM.LSTM_ONLY);
    await worker.setParameters(PAGE_LAYOUT);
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
function canvasForOcr(pixels, orientation, scale) {
  const source = document.createElement('canvas');
  source.width = pixels.width;
  source.height = pixels.height;
  source.getContext('2d').putImageData(pixels, 0, 0);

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
  return canvas;
}

const unscale = (box, scale) => ({ x0: box.x0 / scale, y0: box.y0 / scale, x1: box.x1 / scale, y1: box.y1 / scale });

/** The image's resolution as drawn on the page, in pixels per inch. */
function resolutionOf(pixels, draw) {
  const widthInInches = Math.hypot(draw.ctm[0], draw.ctm[1]) / 72;
  return widthInInches > 0 ? pixels.width / widthInInches : 0;
}

/**
 * The PNG Tesseract reads: the turned image at the scale it reads best, with
 * its resolution recorded (Tesseract judges text sizes by it). With `band`,
 * only that part of its height, as fractions from the top.
 */
async function encodeForOcr(pixels, orientation, draw, { boost = 1, band = null } = {}) {
  const dpi = resolutionOf(pixels, draw);
  const scale = ocrScale(orientation, dpi, boost);
  let canvas = canvasForOcr(pixels, orientation, scale);
  if (band) {
    const top = Math.round(canvas.height * band[0]);
    const part = document.createElement('canvas');
    part.width = canvas.width;
    part.height = Math.max(1, Math.round(canvas.height * band[1]) - top);
    part.getContext('2d').drawImage(canvas, 0, -top);
    canvas.width = 0;
    canvas.height = 0;
    canvas = part;
  }
  const { width, height } = canvas;
  const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = 0;
  canvas.height = 0;
  const recorded = Math.round(Math.min(1200, Math.max(70, (dpi || 72) * scale)));
  return { image: withPngResolution(new Uint8Array(await png.arrayBuffer()), recorded), scale, width, height };
}

/** Tesseract's guess at an image's script and which way its text runs. */
async function detect(image) {
  try {
    const worker = await detector();
    const { data } = await worker.detect(image);
    return data;
  } catch (error) {
    console.warn('Script detection failed', error);
    return null;
  }
}

/** How well the middle of an image, turned this way, reads with these languages. */
async function sampleScore(pixels, orientation, draw, languages) {
  const { image } = await encodeForOcr(pixels, orientation, draw, { band: [0.3, 0.7] });
  const worker = await readerFor(languages);
  const { data } = await worker.recognize(image, {}, { blocks: true, text: false });
  return readingScore(data);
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
 * @returns {Promise<{ lines: object[], languages: string[], detected: string[], turned: boolean }>}
 */
export async function findTextInImages({ source, sourceIndex, rotation, cleaner, languages = 'auto', preferred = [], onProgress }) {
  const manifest = await loadOcrManifest();
  const available = new Set(manifest.languages.map((l) => l.code));
  const fonts = await textFonts();
  const draws = imageDrawsOf(source.pdflibDoc.getPage(sourceIndex)).filter(isTextImageCandidate);
  const lines = [];
  const used = new Set();
  const detectedScripts = new Set();
  let turned = false;
  for (const [index, draw] of draws.entries()) {
    const report = (fraction) => onProgress?.((index + Math.min(1, fraction)) / draws.length);
    const pixels = await cleaner.pixels(source, sourceIndex, draw);
    let orientation = screenOrientation(draw, rotation);
    let encoded = await encodeForOcr(pixels, orientation, draw);

    // The scripts the image is written in, and which way its text runs.
    // Detection at two sizes is more reliable than at one.
    const detections = [];
    if (manifest.scriptDetection) {
      const other = await encodeForOcr(pixels, orientation, draw, { boost: encoded.scale >= 1.5 ? 0.5 : 2 });
      for (const image of [encoded.image, other.image]) {
        const detection = await detect(image);
        if (detection) detections.push(detection);
      }
    }
    report(0.1);
    const scripts = [...new Set(detections.map((d) => d.script).filter((script) => script && script !== 'Common'))];
    scripts.forEach((script) => detectedScripts.add(script));

    const chosen = Array.isArray(languages) ? orderForRecognition(languages.filter((code) => available.has(code))).slice(0, MAX_LANGUAGES) : [];
    const sets = chosen.length ? [chosen] : candidateSets(scripts, preferred, available);

    // Text that runs sideways or upside down, such as a landscape table
    // scanned on an upright page, is read turned upright. Detection is only
    // a guess, so the middle of the image is read both ways to check.
    const surest = [...detections].sort((a, b) => (b.orientation_confidence ?? 0) - (a.orientation_confidence ?? 0))[0];
    const turn = turnFromDetection(surest);
    if (turn) {
      const upright = screenOrientation(draw, rotation + turn);
      const asShown = await sampleScore(pixels, orientation, draw, sets[0]);
      report(0.2);
      const asTurned = await sampleScore(pixels, upright, draw, sets[0]);
      if (asTurned > asShown * 1.1) {
        orientation = upright;
        encoded = await encodeForOcr(pixels, upright, draw);
        turned = true;
      }
    }
    const readFrom = turn ? 0.3 : 0.1;

    // Read with each set of languages and keep the reading with the most
    // confidently read text; the first set wins ties.
    let best = null;
    for (const [attempt, set] of sets.entries()) {
      listener = (message) => {
        if (message.status === 'recognizing text') report(readFrom + ((0.9 - readFrom) * (attempt + message.progress)) / sets.length);
      };
      const worker = await readerFor(set);
      const { data } = await worker.recognize(encoded.image, {}, { blocks: true, text: false });
      const score = readingScore(data);
      if (!best || score > best.score * 1.02) best = { data, score, set };
    }
    best.set.forEach((code) => used.add(code));

    // Table rows come back as one line; each cell becomes its own.
    const across = linesOf(best.data).filter((line) => !isVerticalLine(line));
    const s = encoded.scale;
    const ruleAt = (x0, x1, y0, y1) => hasRule(pixels, orientation, [x0 / s, y0 / s, x1 / s, y1 / s]);
    const pieces = across
      .flatMap((line) => splitLine(line, { ruleAt }))
      .filter((piece) => piece.confidence >= MIN_CONFIDENCE && /[\p{L}\p{N}]/u.test(piece.text))
      .map((piece) => ({
        text: piece.text,
        bbox: unscale(piece.bbox, s),
        baseline: unscale(piece.baseline, s),
        words: piece.words.map((word) => ({ text: word.text, bbox: unscale(word.bbox, s), confidence: word.confidence })),
      }));
    // A first fit in the default style gives each line's size, to draw the
    // candidate styles at; then each line is fitted in its own style.
    const first = [];
    for (const piece of pieces) {
      const ink = await inkExtents(piece.text, DEFAULT_FONT, fonts).catch(() => null);
      const measured = measureInk(pixels, orientation, piece.bbox, piece.baseline);
      first.push({ measured, line: lineFromOcr(piece, draw, orientation, ink, measured) });
    }
    report(0.95);
    const styles = await matchStyles({
      pixels,
      orientation,
      lines: pieces.map((piece, i) => ({ ...piece, size: first[i].line.pixelSize })),
      render: renderer(),
    }).catch((error) => {
      console.warn('Text styles could not be matched', error);
      return pieces.map(() => ({ style: { family: 'sans', bold: false, italic: false }, scaleX: 1, fitWidth: null, wordSpacing: 0 }));
    });
    for (const [i, piece] of pieces.entries()) {
      const { style, scaleX, fitWidth, wordSpacing } = styles[i];
      const font = fontName(style.family, style);
      const ink = await inkExtents(piece.text, font, fonts).catch(() => null);
      const line = lineFromOcr(piece, draw, orientation, ink, first[i].measured);
      const rect = boxToPixels(line.box, pixels.width, pixels.height);
      const { ink: color } = estimateColors(pixels.data, pixels.width, pixels.height, rect);
      // A justified line spans from its first glyph's start to its last ink.
      const span = fitWidth ? (piece.bbox.x1 + 0.04 * line.pixelSize - line.originX) * line.pixelLength : null;
      lines.push({ ...line, font, scaleX, fitWidth: span, wordSpacing, color: rgbToHex(color), id: `${draw.path.join('/')}#${lines.length}` });
    }
  }
  listener = null;
  onProgress?.(1);
  return { lines, languages: orderForRecognition([...used]), detected: [...detectedScripts], turned };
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
