/**
 * Which of the editor's text styles looks most like the text in a picture,
 * so changed words look like the words around them. Each candidate style
 * draws the words that were read, and its drawing is compared with the
 * picture of those words: their shapes (correlation, after both are
 * fitted to the same box) and how heavy their strokes are (ink mass).
 *
 * - The family (sans, serif, mono) is decided once per page, from its
 *   Latin words: documents rarely mix families, and a short word alone
 *   says little.
 * - Bold and italic are decided per line: headings and names often are.
 * - Width: fonts differ in how wide they draw the same letters. The ratio
 *   of the picture's word widths to the style's gives `scaleX`.
 * - Spacing: justified lines (words spread out, or ending at the margin
 *   other full lines end at) get the width they span, so a changed line
 *   can span it too. Other lines keep the width of their gaps.
 *
 * No DOM here: `render` draws text (a canvas in the browser, see
 * ui/font-render.js; @napi-rs/canvas in tests).
 */

/** Height of the grid words are compared on, in cells. */
const GRID = 24;
const MAX_FAMILY_WORDS = 16;
const MAX_LINE_WORDS = 6;
/** A style has to beat the plain one by this much. */
const MARGIN = 0.006;
const MIN_SCALE = 0.85;
const MAX_SCALE = 1.15;
/** Gaps wider than the font's by this much (em) mean justified text. */
const JUSTIFIED_GAP = 0.12;
/** Lines ending this close (em) end at the same margin. */
const MARGIN_TOLERANCE = 0.15;
/** Limits (em) to how much wider or narrower than the font's own spaces are kept. */
const MAX_WIDER = 0.4;
const MAX_TIGHTER = 0.15;

const LATIN_WORD = /^[A-Za-z][A-Za-z'’-]{2,}$/;
const LATIN = /[A-Za-z]/;
/** Words OCR is sure of; it sometimes reads words of other scripts as Latin ones. */
const SURE = 80;

/** True for a line mostly in Latin letters. */
function isLatinLine(text) {
  const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
  return letters.length > 0 && letters.filter((ch) => LATIN.test(ch)).length >= 0.6 * letters.length;
}

/**
 * @typedef {{ family: 'sans' | 'serif' | 'mono', bold: boolean, italic: boolean }} Style
 * @typedef {{ data: Float32Array, width: number, height: number }} Ink - 0 (paper) to 1 (ink)
 * @typedef {(text: string, style: Style, size: number) => Promise<Ink>} Renderer
 */

// ---------- Pictures of words ----------

/** Luminance of an image pixel, white where transparent. */
function luminance(data, i) {
  return data[i + 3] < 128 ? 255 : 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
}

/**
 * The ink of a rectangle of the turned image, as 0 to 1 per pixel: paper
 * and ink levels come from the rectangle itself, so faint and dark prints
 * compare alike.
 * @param {ImageData} pixels
 * @param {{ fromTurned: (x: number, y: number) => number[] }} orientation
 * @param {{ x0: number, y0: number, x1: number, y1: number }} box - turned pixels
 * @returns {Ink | null}
 */
export function inkOf(pixels, orientation, box, pad = 2) {
  const x0 = Math.floor(box.x0) - pad;
  const y0 = Math.floor(box.y0) - pad;
  const width = Math.ceil(box.x1) + pad - x0;
  const height = Math.ceil(box.y1) + pad - y0;
  if (width < 4 || height < 4) return null;
  const lum = new Float32Array(width * height);
  const histogram = new Uint32Array(256);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [col, row] = orientation.fromTurned(x0 + x + 0.5, y0 + y + 0.5).map(Math.floor);
      const inside = col >= 0 && row >= 0 && col < pixels.width && row < pixels.height;
      const value = inside ? luminance(pixels.data, (row * pixels.width + col) * 4) : 255;
      lum[y * width + x] = value;
      histogram[Math.round(value)] += 1;
    }
  }
  const level = (fraction) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += histogram[v];
      if (seen >= fraction * lum.length) return v;
    }
    return 255;
  };
  const paper = level(0.9);
  const dark = level(0.03);
  if (paper - dark < 40) return null;
  const data = new Float32Array(lum.length);
  for (let i = 0; i < lum.length; i++) data[i] = Math.min(1, Math.max(0, (paper - lum[i]) / (paper - dark)));
  return { data, width, height };
}

/** The box around an ink map's ink. */
function inkBox({ data, width, height }, threshold = 0.3) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[y * width + x] < threshold) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  return x1 < x0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

/** Resamples the ink inside `box` onto a `w` × `h` grid (averaging). */
function resample(ink, box, w, h) {
  const out = new Float32Array(w * h);
  const sx = (box.x1 - box.x0) / w;
  const sy = (box.y1 - box.y0) / h;
  const steps = 3;
  for (let gy = 0; gy < h; gy++) {
    for (let gx = 0; gx < w; gx++) {
      let sum = 0;
      for (let j = 0; j < steps; j++) {
        for (let i = 0; i < steps; i++) {
          const x = Math.floor(box.x0 + (gx + (i + 0.5) / steps) * sx);
          const y = Math.floor(box.y0 + (gy + (j + 0.5) / steps) * sy);
          if (x >= 0 && y >= 0 && x < ink.width && y < ink.height) sum += ink.data[y * ink.width + x];
        }
      }
      out[gy * w + gx] = sum / (steps * steps);
    }
  }
  return out;
}

/** A 3 × 3 box blur, so a pixel's shift doesn't count as a difference. */
function blur(grid, w, h) {
  const out = new Float32Array(grid.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          sum += grid[yy * w + xx];
          n += 1;
        }
      }
      out[y * w + x] = sum / n;
    }
  }
  return out;
}

function correlation(a, b) {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < a.length; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= a.length;
  mb /= b.length;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

const mean = (grid) => grid.reduce((n, v) => n + v, 0) / grid.length;

/** A Gaussian blur of an ink map (separable), `sigma` in pixels. */
function gaussian(ink, sigma) {
  const radius = Math.ceil(sigma * 2.5);
  const kernel = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)));
  const sum = kernel.reduce((a, b) => a + b, 0);
  const { width, height } = ink;
  const pass = (source, horizontal) => {
    const out = new Float32Array(source.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let v = 0;
        for (let k = -radius; k <= radius; k++) {
          const xx = horizontal ? Math.min(width - 1, Math.max(0, x + k)) : x;
          const yy = horizontal ? y : Math.min(height - 1, Math.max(0, y + k));
          v += source[yy * width + xx] * kernel[k + radius];
        }
        out[y * width + x] = v / sum;
      }
    }
    return out;
  };
  return { data: pass(pass(ink.data, true), false), width, height };
}

/**
 * Stretches an ink map so its paper is 0 and its darkest ink 1, as
 * pictures are read (inkOf): a blurred drawing then has strokes as heavy
 * as a blurred picture of the same strokes.
 */
function normalize(ink) {
  const sorted = Float32Array.from(ink.data).sort();
  const paper = sorted[Math.floor(0.1 * (sorted.length - 1))];
  const dark = sorted[Math.floor(0.97 * (sorted.length - 1))];
  if (dark - paper < 0.05) return ink;
  return { ...ink, data: ink.data.map((v) => Math.min(1, Math.max(0, (v - paper) / (dark - paper)))) };
}

/** Blurs, in pixels, a drawing is tried at: scans are rarely sharp. */
const SOFTNESS = [0, 0.7, 1.2, 1.8];

function compareOnGrid(scan, scanBox, drawn) {
  const drawnBox = inkBox(drawn);
  if (!drawnBox) return null;
  const w = Math.max(4, Math.round((GRID * (scanBox.x1 - scanBox.x0)) / (scanBox.y1 - scanBox.y0)));
  const a = resample(scan, scanBox, w, GRID);
  const b = resample(drawn, drawnBox, w, GRID);
  const mass = mean(a) / Math.max(1e-6, mean(b));
  const shape = correlation(blur(a, w, GRID), blur(b, w, GRID));
  return {
    score: shape - 0.5 * Math.abs(Math.log(mass)),
    shape,
    mass,
    widthRatio: (scanBox.x1 - scanBox.x0) / (drawnBox.x1 - drawnBox.x0),
  };
}

/**
 * How alike a picture of a word and a drawing of it are, both fitted to
 * the same box: their shapes (correlation), less how much heavier or
 * lighter one's strokes are. The drawing is softened as much as the
 * picture is (the best of a few blurs). Also the ratio of their widths.
 */
export function compareWord(scan, drawn) {
  const scanBox = inkBox(scan);
  if (!scanBox) return null;
  let best = null;
  for (const sigma of SOFTNESS) {
    const result = compareOnGrid(scan, scanBox, sigma ? normalize(gaussian(drawn, sigma)) : drawn);
    if (result && (!best || result.score > best.score)) best = result;
  }
  // Width from the sharp drawing: blurring widens ink.
  const sharpBox = inkBox(drawn);
  if (best && sharpBox) best.widthRatio = (scanBox.x1 - scanBox.x0) / (sharpBox.x1 - sharpBox.x0);
  return best;
}

// ---------- Styles ----------

const STYLE_KEY = ({ family, bold, italic }) => `${family}${bold ? '-bold' : ''}${italic ? '-italic' : ''}`;
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
};
const clampScale = (s) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

/**
 * The style of each line of text in a picture.
 * @param {object} options
 * @param {ImageData} options.pixels - the picture, as decoded
 * @param {object} options.orientation - see pdf/image-text.js screenOrientation
 * @param {Array<{ text: string, size: number, words: Array<{ text: string, bbox: object }>, bbox: object }>} options.lines
 *   - turned pixels; `size` is the font size in those pixels
 * @param {Renderer} options.render
 * @returns {Promise<Array<{ style: Style, scaleX: number, fitWidth: number | null, wordSpacing: number }>>}
 *   `fitWidth` in turned pixels, for justified lines; `wordSpacing` (em) for
 *   other lines: the extra space after each space that keeps their gaps
 */
export async function matchStyles({ pixels, orientation, lines, render }) {
  const drawings = new Map();
  const drawn = (text, style, size) => {
    const key = `${STYLE_KEY(style)}\u0000${Math.round(size * 4)}\u0000${text}`;
    if (!drawings.has(key)) drawings.set(key, render(text, style, size));
    return drawings.get(key);
  };
  const pictures = new Map();
  const picture = (word) => {
    if (!pictures.has(word)) pictures.set(word, inkOf(pixels, orientation, word.bbox));
    return pictures.get(word);
  };

  /** Mean comparison of words with a style; null if none could be compared. */
  async function scoreStyle(words, style, size) {
    const results = [];
    for (const word of words) {
      const scan = picture(word);
      if (!scan) continue;
      const result = compareWord(scan, await drawn(word.text, style, size));
      if (result) results.push(result);
    }
    if (results.length === 0) return null;
    return {
      score: results.reduce((n, r) => n + r.score, 0) / results.length,
      widthRatio: median(results.map((r) => r.widthRatio)),
    };
  }

  // The family, from the page's longer Latin words in Latin lines. Pages
  // of other scripts keep sans: their digits and punctuation look so.
  const latinWords = lines
    .filter((line) => isLatinLine(line.text))
    .flatMap((line) => line.words.map((word) => ({ word, size: line.size })))
    .filter(({ word }) => LATIN_WORD.test(word.text) && (word.confidence ?? 100) >= SURE)
    .sort((a, b) => b.word.text.length - a.word.text.length)
    .slice(0, MAX_FAMILY_WORDS);
  let family = 'sans';
  if (latinWords.length) {
    let best = -Infinity;
    for (const candidate of ['sans', 'serif', 'mono']) {
      let total = 0;
      for (const { word, size } of latinWords) {
        const result = await scoreStyle([word], { family: candidate, bold: false, italic: false }, size);
        total += result?.score ?? 0;
      }
      if (total > best + (candidate === 'sans' ? 0 : MARGIN * latinWords.length)) {
        best = total;
        family = candidate;
      }
    }
  }

  // Weight and slant per line, and widths.
  const results = [];
  for (const line of lines) {
    const words = line.words
      .filter((w) => [...w.text].length >= 2)
      .sort((a, b) => [...b.text].length - [...a.text].length)
      .slice(0, MAX_LINE_WORDS);
    const plain = { family, bold: false, italic: false };
    let style = plain;
    let widthRatio = null;
    if (words.length) {
      const base = await scoreStyle(words, plain, line.size);
      let best = base;
      const candidates = [{ family, bold: true, italic: false }];
      // Only Latin, Greek and Cyrillic fonts have italics.
      if (isLatinLine(line.text)) candidates.push({ family, bold: false, italic: true }, { family, bold: true, italic: true });
      for (const candidate of candidates) {
        const result = await scoreStyle(words, candidate, line.size);
        if (result && (!best || result.score > best.score + MARGIN)) {
          best = result;
          style = candidate;
        }
      }
      widthRatio = best?.widthRatio ?? null;
    }
    results.push({ line, style, widthRatio });
  }

  // Short lines say little about widths: they take the page's.
  const pageRatio = median(results.filter((r) => r.widthRatio && [...r.line.text].length >= 8).map((r) => r.widthRatio)) ?? 1;
  const measured = [];
  for (const { line, style, widthRatio } of results) {
    const ratio = widthRatio && [...line.text].length >= 8 ? widthRatio : pageRatio;
    const scaleX = Math.abs(ratio - 1) < 0.02 ? 1 : clampScale(ratio);
    measured.push({ line, style, scaleX, spacing: await spacingOf(line, style, scaleX, drawn) });
  }
  const atMargin = marginLines(measured.map(({ line, spacing }) => (spacing ? line : null)));
  return measured.map(({ style, scaleX, spacing }, i) => {
    if (!spacing) return { style, scaleX, fitWidth: null, wordSpacing: 0 };
    // Justified: the words are spread out, or the line ends where the
    // other full lines do.
    const justified = spacing.extra > JUSTIFIED_GAP || (atMargin[i] && spacing.extra > -MAX_TIGHTER);
    if (justified) return { style, scaleX, fitWidth: spacing.span, wordSpacing: 0 };
    // Other lines keep their own gaps, so unchanged words stay in place.
    const extra = Math.min(MAX_WIDER, Math.max(-MAX_TIGHTER, spacing.extra));
    return { style, scaleX, fitWidth: null, wordSpacing: Math.abs(extra) < 0.01 ? 0 : extra };
  });
}

/**
 * How the words of a line are spaced, compared with the style's own
 * spaces: the line's span in the picture (turned pixels, first ink to
 * last), and the extra space after each space (em, may be negative) that
 * makes its text, drawn whole, span it too. Null for lines of one word.
 */
async function spacingOf(line, style, scaleX, drawn) {
  const words = line.words.filter((w) => w.text.trim());
  if (words.length < 2) return null;
  const left = Math.min(...words.map((w) => w.bbox.x0));
  const right = Math.max(...words.map((w) => w.bbox.x1));
  const text = words.map((w) => w.text).join(' ');
  const box = inkBox(await drawn(text, style, line.size));
  if (!box) return null;
  const natural = (box.x1 - box.x0) * scaleX;
  const span = right - left;
  return { span, extra: (span - natural) / (words.length - 1) / (line.size * scaleX) };
}

/**
 * Which lines end where at least 3 other lines of several words end: a
 * justified column's right margin. Ends are compared square to the text,
 * as scans are often a little skewed.
 * @param {Array<object | null>} lines - null for lines to leave out
 */
function marginLines(lines) {
  const angles = lines
    .filter((line) => line?.baseline && line.baseline.x1 - line.baseline.x0 > 4 * line.size)
    .map(({ baseline: b }) => Math.atan2(b.y1 - b.y0, b.x1 - b.x0));
  const skew = median(angles) ?? 0;
  const [cos, sin] = [Math.cos(skew), Math.sin(skew)];
  const ends = lines.map((line) => {
    if (!line || line.words.length < 3) return null;
    const right = Math.max(...line.words.map((w) => w.bbox.x1));
    const middle = (Math.min(...line.words.map((w) => w.bbox.y0)) + Math.max(...line.words.map((w) => w.bbox.y1))) / 2;
    return { at: right * cos + middle * sin, size: line.size };
  });
  return ends.map((end, i) => {
    if (!end) return false;
    const near = ends.filter((other, j) =>
      other && j !== i && Math.abs(other.at - end.at) <= Math.max(2, MARGIN_TOLERANCE * Math.min(end.size, other.size)));
    return near.length >= 3;
  });
}
