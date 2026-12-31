/**
 * Working with Tesseract's results: the lines it found, how well a result
 * reads, and lines split where they cross from one table cell to the next.
 * No DOM here, so it runs in Node too (and is unit-tested there).
 */

/** Lines of a Tesseract result, in reading order. */
export const linesOf = (data) =>
  (data?.blocks ?? []).flatMap((block) => (block.paragraphs ?? []).flatMap((paragraph) => paragraph.lines ?? []));

const length = (text) => [...text].length;

/**
 * True for a line Tesseract read running up or down the image: a box much
 * taller than wide around several characters. Tesseract reads sideways
 * text that way by itself, but the editor places lines left to right, so
 * it turns sideways images upright instead (see turnFromDetection).
 */
export function isVerticalLine(line) {
  const { x0, y0, x1, y1 } = line.bbox;
  return length(line.text.trim()) > 2 && y1 - y0 > 1.5 * (x1 - x0);
}

/**
 * How much confidently read text a result has: confidence × length,
 * summed over the words of its left-to-right lines.
 */
export function readingScore(data) {
  return linesOf(data)
    .filter((line) => !isVerticalLine(line))
    .flatMap((line) => line.words ?? [])
    .reduce((n, word) => n + (word.confidence / 100) * length(word.text.trim()), 0);
}

/** Table rules that Tesseract reads as characters. */
const RULE = /^[|¦│┃]+$/u;
const RULE_EDGES = /^[|¦│┃]+|[|¦│┃]+$/gu;
const PUNCTUATION = /^[\p{P}\p{S}]+$/u;

/**
 * A word without what isn't part of it at its start or end: table rules
 * read as "|" (its box shrinks past them, so cleaning the word leaves the
 * rules in the picture), and dots with no width, which Tesseract sometimes
 * adds after a word next to a rule.
 */
function cleanWord(word) {
  const symbols = word.symbols ?? [];
  const text = word.text.trim();
  const bbox = { ...word.bbox };
  const bySymbol = symbols.length > 0 && symbols.map((s) => s.text).join('') === text;
  if (!bySymbol) {
    return {
      text: text.replace(RULE_EDGES, ''),
      bbox,
      confidence: word.confidence,
      ruleBefore: /^[|¦│┃]/u.test(text),
      ruleAfter: /[|¦│┃]$/u.test(text),
    };
  }
  const isRule = (symbol) => RULE.test(symbol.text);
  const isPhantom = (symbol) => PUNCTUATION.test(symbol.text) && symbol.bbox.x1 - symbol.bbox.x0 <= 2;
  let first = 0;
  let ruleBefore = false;
  while (first < symbols.length && (isRule(symbols[first]) || isPhantom(symbols[first]))) {
    if (isRule(symbols[first])) {
      ruleBefore = true;
      bbox.x0 = Math.max(bbox.x0, symbols[first].bbox.x1);
    }
    first += 1;
  }
  let last = symbols.length - 1;
  let ruleAfter = false;
  while (last >= first && (isRule(symbols[last]) || isPhantom(symbols[last]))) {
    if (isRule(symbols[last])) {
      ruleAfter = true;
      bbox.x1 = Math.min(bbox.x1, symbols[last].bbox.x0);
    }
    last -= 1;
  }
  return {
    text: symbols.slice(first, last + 1).map((s) => s.text).join(''),
    bbox,
    confidence: word.confidence,
    ruleBefore,
    ruleAfter,
  };
}

/**
 * Splits an OCR line where it crosses a table's cell border or a blank
 * stretch (such as a space left for a handwritten number): at rules, and
 * at gaps wider than `gap` times the height of its words. Within a
 * paragraph, even fully justified, gaps stay well under that.
 * Each piece keeps the line's baseline.
 * @param {{ words?: object[], baseline: object, bbox: object, text: string, confidence: number }} line
 * @param {object} [options]
 * @param {number} [options.gap]
 * @param {(x0: number, x1: number, y0: number, y1: number) => boolean} [options.ruleAt] - whether
 *   the picture has a rule (a line from top to bottom) across the line between x0 and x1.
 *   Tesseract reads rules as "|", but also as "." or "!", or not at all.
 * @returns {Array<{ text: string, confidence: number, bbox: {x0,y0,x1,y1}, baseline: object, words: Array<{ text: string, bbox: object }> }>}
 */
export function splitLine(line, { gap = 2, ruleAt = () => false } = {}) {
  const { y0, y1 } = line.bbox;
  const words = [];
  let breakNext = false;
  for (const raw of line.words ?? []) {
    const text = raw.text.trim();
    if (!text) continue;
    if (RULE.test(text) || (PUNCTUATION.test(text) && ruleAt(raw.bbox.x0, raw.bbox.x1, y0, y1))) {
      breakNext = true;
      continue;
    }
    const word = cleanWord(raw);
    if (!word.text) {
      breakNext = true;
      continue;
    }
    const previous = words.at(-1);
    const ruled = previous && ruleAt(previous.bbox.x1, word.bbox.x0, y0, y1);
    words.push({ ...word, breakBefore: breakNext || word.ruleBefore || ruled });
    breakNext = word.ruleAfter;
  }
  if (words.length === 0) {
    const text = line.text?.replace(/\s+/g, ' ').trim() ?? '';
    return text && !RULE.test(text) && !line.words?.length
      ? [{ text, confidence: line.confidence, bbox: line.bbox, baseline: line.baseline, words: [{ text, bbox: line.bbox }] }]
      : [];
  }

  const heights = words.map((w) => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
  const height = heights[Math.floor(heights.length / 2)] || line.bbox.y1 - line.bbox.y0;
  const pieces = [[words[0]]];
  for (const word of words.slice(1)) {
    const previous = pieces.at(-1).at(-1);
    if (word.breakBefore || word.bbox.x0 - previous.bbox.x1 > gap * height) pieces.push([word]);
    else pieces.at(-1).push(word);
  }

  return pieces.map((piece) => {
    const chars = piece.reduce((n, w) => n + length(w.text), 0);
    return {
      text: piece.map((w) => w.text).join(' '),
      confidence: piece.reduce((n, w) => n + w.confidence * length(w.text), 0) / chars,
      bbox: {
        x0: Math.min(...piece.map((w) => w.bbox.x0)),
        y0: Math.min(...piece.map((w) => w.bbox.y0)),
        x1: Math.max(...piece.map((w) => w.bbox.x1)),
        y1: Math.max(...piece.map((w) => w.bbox.y1)),
      },
      baseline: line.baseline,
      words: piece.map((w) => ({ text: w.text, bbox: w.bbox, confidence: w.confidence })),
    };
  });
}

// Tesseract reads best when text is 20 to 40 pixels tall: about what a
// 10–12 pt font gives at 300 dpi. Scans at lower resolutions, and small
// images such as screenshots, read better enlarged; very large images are
// reduced, which also keeps reading fast.
export const TARGET_DPI = 300;
const MAX_SCALE = 2;
const SMALL_SIDE = 1500;
const LARGE_SIDE = 4000;

/**
 * The scale to read an image at.
 * @param {{ width: number, height: number }} size - pixels
 * @param {number} dpi - the image's resolution as drawn on the page
 * @param {number} [boost] - a further factor (for a second look at another size)
 */
export function ocrScale({ width, height }, dpi, boost = 1) {
  const longest = Math.max(width, height);
  let scale = 1;
  if (dpi > 0 && dpi < TARGET_DPI) scale = Math.min(MAX_SCALE, TARGET_DPI / dpi);
  if (longest < SMALL_SIDE) scale = MAX_SCALE;
  scale = Math.min(scale, LARGE_SIDE / longest);
  return Math.min(scale * boost, (LARGE_SIDE * 1.25) / longest);
}

/**
 * Which way to turn an image so its text reads upright, from Tesseract's
 * orientation detection: 0, 90, 180 or 270 degrees clockwise. Below
 * `minConfidence`, the image is taken as upright.
 * @param {{ orientation_degrees?: number | null, orientation_confidence?: number | null } | null} detection
 */
export function turnFromDetection(detection, minConfidence = 0.5) {
  const degrees = detection?.orientation_degrees;
  if (![90, 180, 270].includes(degrees)) return 0;
  return (detection.orientation_confidence ?? 0) >= minConfidence ? degrees : 0;
}
