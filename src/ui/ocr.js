import { imageDrawsOf } from '../pdf/edit-text.js';
import {
  boxToPixels,
  estimateColors,
  isTextImageCandidate,
  lineFromOcr,
  rgbToHex,
  screenOrientation,
} from '../pdf/image-text.js';

/**
 * Reads text in a page's images with Tesseract.js (OCR). Everything runs
 * on this device: the OCR engine, its WebAssembly core and the English
 * language data are served by the app itself (see
 * scripts/copy-pdfjs-assets.mjs), and loaded only the first time it's used.
 */

const MIN_CONFIDENCE = 55;
// Tesseract reads best with text 20–40 px tall. Small images are enlarged,
// very large ones reduced, which also keeps recognition fast.
const SMALL_SIDE = 1500;
const LARGE_SIDE = 4000;

let workerPromise = null;
let listener = null;

function getWorker() {
  workerPromise ??= (async () => {
    const { default: Tesseract } = await import('tesseract.js/dist/tesseract.esm.min.js');
    const base = new URL(`${import.meta.env.BASE_URL}tesseract/`, window.location.href).href;
    return Tesseract.createWorker('eng', Tesseract.OEM.LSTM_ONLY, {
      workerPath: `${base}worker.min.js`,
      corePath: `${base}core/`,
      langPath: `${base}lang`,
      // Load the worker from its own URL (not a blob:), as the CSP requires.
      workerBlobURL: false,
      gzip: true,
      logger: (message) => listener?.(message),
    });
  })();
  workerPromise.catch(() => {
    workerPromise = null;
  });
  return workerPromise;
}

/** The image's pixels, turned the way it appears on screen and scaled for OCR. */
function canvasForOcr(pixels, orientation) {
  const source = document.createElement('canvas');
  source.width = pixels.width;
  source.height = pixels.height;
  source.getContext('2d').putImageData(pixels, 0, 0);

  const longest = Math.max(orientation.width, orientation.height);
  const scale = longest < SMALL_SIDE ? Math.min(2, LARGE_SIDE / longest) : Math.min(1, LARGE_SIDE / longest);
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
function linesOf(data) {
  return (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines));
}

const unscale = (box, scale) => ({ x0: box.x0 / scale, y0: box.y0 / scale, x1: box.x1 / scale, y1: box.y1 / scale });

/**
 * Finds lines of text in the images on a page.
 * @param {object} options
 * @param {object} options.source - the source document
 * @param {number} options.sourceIndex
 * @param {number} options.rotation - the page's rotation as shown
 * @param {{ pixels: Function }} options.cleaner - see image-pixels.js
 * @param {(fraction: number) => void} [options.onProgress]
 * @returns {Promise<object[]>} lines: text, region, box, path, color
 */
export async function findTextInImages({ source, sourceIndex, rotation, cleaner, onProgress }) {
  const draws = imageDrawsOf(source.pdflibDoc.getPage(sourceIndex)).filter(isTextImageCandidate);
  const lines = [];
  for (const [index, draw] of draws.entries()) {
    listener = (message) => {
      if (message.status === 'recognizing text') onProgress?.((index + message.progress) / draws.length);
    };
    const pixels = await cleaner.pixels(source, sourceIndex, draw);
    const orientation = screenOrientation(draw, rotation);
    const { canvas, scale } = canvasForOcr(pixels, orientation);
    const worker = await getWorker();
    const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
    canvas.width = 0;
    canvas.height = 0;

    for (const raw of linesOf(data)) {
      if (raw.confidence < MIN_CONFIDENCE || !/[\p{L}\p{N}]/u.test(raw.text)) continue;
      const line = lineFromOcr({ text: raw.text, bbox: unscale(raw.bbox, scale), baseline: unscale(raw.baseline, scale) }, draw, orientation);
      const rect = boxToPixels(line.box, pixels.width, pixels.height);
      const { ink } = estimateColors(pixels.data, pixels.width, pixels.height, rect);
      lines.push({ ...line, color: rgbToHex(ink), id: `${draw.path.join('/')}#${lines.length}` });
    }
  }
  listener = null;
  onProgress?.(1);
  return lines;
}

/** Whether a page has images that may contain text. */
export function hasTextImages(source, sourceIndex) {
  return imageDrawsOf(source.pdflibDoc.getPage(sourceIndex)).some(isTextImageCandidate);
}
